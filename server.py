"""AntiSlopy's authenticated, metered audio processing service."""
import io
from contextlib import contextmanager
import json
import os
import secrets
import smtplib
import sqlite3
import subprocess
import tempfile
import threading
import time
from email.message import EmailMessage
from pathlib import Path
from urllib.parse import urlparse

from flask import Flask, abort, jsonify, request, send_file, send_from_directory, session
from itsdangerous import URLSafeTimedSerializer, BadSignature, SignatureExpired
from werkzeug.security import generate_password_hash, check_password_hash
import stripe

ROOT = Path(__file__).resolve().parent
DB = os.environ.get('ANTISLOPY_DB', str(ROOT / 'instance' / 'app.sqlite3'))
APP_URL = os.environ.get('APP_URL', 'http://127.0.0.1:8766').rstrip('/')
DEV = os.environ.get('APP_ENV') == 'development'
# Trial mode (default): no accounts or credits; set TRIAL_MODE=0 to restore metering.
TRIAL = os.environ.get('TRIAL_MODE', '1') == '1'
if DEV and urlparse(APP_URL).hostname not in ('localhost', '127.0.0.1', '::1'):
    raise RuntimeError('Development verification is restricted to localhost')
if not DEV and (urlparse(APP_URL).scheme != 'https' or urlparse(APP_URL).hostname in ('localhost', '127.0.0.1', '::1')):
    raise RuntimeError('APP_URL must be the public HTTPS origin')
secret = os.environ.get('SECRET_KEY')
if not secret:
    if not DEV:
        raise RuntimeError('SECRET_KEY must be configured')
    secret = 'local-development-only-secret-not-for-production'
app = Flask(__name__, static_folder=None)
app.secret_key = secret
app.config.update(MAX_CONTENT_LENGTH=64 * 1024 * 1024, SESSION_COOKIE_HTTPONLY=True,
                  SESSION_COOKIE_SAMESITE='Lax', SESSION_COOKIE_SECURE=not DEV)
tokens = URLSafeTimedSerializer(secret, salt='email-verification-v1')
Path(DB).parent.mkdir(parents=True, exist_ok=True)
lock = threading.Lock()
rate = {}


@contextmanager
def db():
    con = sqlite3.connect(DB, timeout=30)
    con.row_factory = sqlite3.Row
    try:
        with con:
            yield con
    finally:
        con.close()


def init_db():
    with db() as con:
        con.executescript('''
        CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE,
          password TEXT NOT NULL, verified INTEGER NOT NULL DEFAULT 0,
          credits INTEGER NOT NULL DEFAULT 2, created INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS fulfilled(invoice_id TEXT PRIMARY KEY, user_id INTEGER NOT NULL,
          credits INTEGER NOT NULL, created INTEGER NOT NULL);
        ''')
init_db()


def fail(message, code=400):
    return jsonify(error=message), code


def limit(key, maximum, seconds):
    now = time.time()
    with lock:
        hits = [t for t in rate.get(key, []) if t > now - seconds]
        if len(hits) >= maximum:
            rate[key] = hits
            return False
        hits.append(now)
        rate[key] = hits
        if len(rate) > 5000:
            for k, values in list(rate.items()):
                if not values or values[-1] < now - 3600:
                    del rate[k]
        return True


def user():
    uid = session.get('uid')
    if not uid:
        return None
    with db() as con:
        return con.execute('SELECT id,email,verified,credits FROM users WHERE id=?', (uid,)).fetchone()


def auth():
    u = user()
    return u if u and u['verified'] else None


@app.before_request
def protection():
    if request.method != 'POST' or request.path == '/api/stripe/webhook':
        return None
    origin = request.headers.get('Origin')
    if origin and origin.rstrip('/') != APP_URL:
        return fail('Invalid origin', 403)
    if not secrets.compare_digest(request.headers.get('X-CSRF-Token', ''), session.get('csrf', '') or 'missing'):
        return fail('Invalid request token', 403)
    return None


@app.after_request
def headers(response):
    response.headers['X-Content-Type-Options'] = 'nosniff'
    response.headers['X-Frame-Options'] = 'DENY'
    response.headers['Referrer-Policy'] = 'strict-origin-when-cross-origin'
    response.headers['Cache-Control'] = 'no-store' if request.path.startswith('/api/') else 'no-cache'
    response.headers['Content-Security-Policy'] = "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
    return response


@app.get('/')
def index():
    return send_from_directory(ROOT, 'index.html')


@app.get('/<path:name>')
def assets(name):
    if name not in {'app.js', 'audio-engine.js', 'styles.css', 'i18n.js', 'ui.js', 'vendor/soundtouch-offline.js', 'vendor/soundtouch-processor.js'}:
        abort(404)
    return send_from_directory(ROOT, name)


@app.errorhandler(RuntimeError)
def engine_missing(error):
    app.logger.error('%s', error)
    return fail('The audio engine is not installed on the server (FFmpeg).', 503)


@app.get('/api/session')
def get_session():
    session.setdefault('csrf', secrets.token_urlsafe(32))
    u = user()
    return jsonify(csrf=session['csrf'], user=dict(u) if u else None, trial=TRIAL,
                   payments=bool(os.environ.get('STRIPE_SECRET_KEY') and os.environ.get('STRIPE_PRICE_ID') and os.environ.get('STRIPE_WEBHOOK_SECRET')))


def send_verification(email, link):
    host = os.environ.get('SMTP_HOST')
    if not host:
        if DEV:
            return
        raise RuntimeError('SMTP is not configured')
    msg = EmailMessage()
    msg['From'] = os.environ['SMTP_FROM']
    msg['To'] = email
    msg['Subject'] = 'Verify your AntiSlopy account'
    msg.set_content('Confirm your AntiSlopy account (link expires in 24 hours):\n' + link)
    with smtplib.SMTP(host, int(os.environ.get('SMTP_PORT', '587')), timeout=15) as smtp:
        smtp.starttls()
        if os.environ.get('SMTP_USER'):
            smtp.login(os.environ['SMTP_USER'], os.environ['SMTP_PASSWORD'])
        smtp.send_message(msg)


@app.post('/api/register')
def register():
    if not limit('register:' + request.remote_addr, 5, 3600):
        return fail('Too many attempts. Try later.', 429)
    data = request.get_json(silent=True) or {}
    email = str(data.get('email', '')).strip().lower()
    password = str(data.get('password', ''))
    if len(email) > 254 or email.count('@') != 1 or len(password) < 10 or len(password) > 256:
        return fail('Enter a valid email and a password of at least 10 characters.')
    try:
        with db() as con:
            cursor = con.execute('INSERT INTO users(email,password,created) VALUES(?,?,?)', (email, generate_password_hash(password), int(time.time())))
            uid = cursor.lastrowid
            link = APP_URL + '/api/verify?token=' + tokens.dumps(uid)
            send_verification(email, link)
    except sqlite3.IntegrityError:
        return fail('Account could not be created.', 409)
    except Exception:
        app.logger.exception('Verification email failed')
        return fail('Email delivery is not configured. Please try later.', 503)
    result = {'message': 'Check your email to verify your account.'}
    if DEV and os.environ.get('DEV_SHOW_VERIFY_LINK') == '1':
        result['dev_verify_link'] = link
    return jsonify(result)


@app.get('/api/verify')
def verify():
    try:
        uid = tokens.loads(request.args.get('token', ''), max_age=86400)
    except (BadSignature, SignatureExpired):
        return 'Verification link is invalid or expired.', 400
    with db() as con:
        con.execute('UPDATE users SET verified=1 WHERE id=?', (uid,))
    return 'Email verified. You can return to AntiSlopy and sign in.'


@app.post('/api/login')
def login():
    if not limit('login:' + request.remote_addr, 12, 300):
        return fail('Too many attempts. Try later.', 429)
    data = request.get_json(silent=True) or {}
    email = str(data.get('email', '')).strip().lower()
    with db() as con:
        u = con.execute('SELECT * FROM users WHERE email=?', (email,)).fetchone()
    if not u or not check_password_hash(u['password'], str(data.get('password', ''))):
        return fail('Invalid credentials.', 401)
    if not u['verified']:
        return fail('Verify your email first.', 403)
    session.clear()
    session['uid'] = u['id']
    session['csrf'] = secrets.token_urlsafe(32)
    return jsonify(csrf=session['csrf'], user={'id':u['id'],'email':u['email'],'credits':u['credits'],'verified':1})


@app.post('/api/logout')
def logout():
    session.clear()
    return jsonify(ok=True)


def audio_file():
    upload = request.files.get('file')
    if not upload:
        raise ValueError('Choose an audio file.')
    root = os.environ.get('TMPDIR') or tempfile.gettempdir()
    temp = tempfile.TemporaryDirectory(prefix='antislopy-', dir=root)
    path = Path(temp.name) / 'input'
    upload.save(path)
    try:
        probe = subprocess.run(['ffprobe','-v','error','-show_entries','format=duration','-of','json',str(path)], capture_output=True, timeout=30)
    except FileNotFoundError:
        temp.cleanup()
        raise RuntimeError('FFmpeg is not installed')
    if probe.returncode:
        temp.cleanup()
        raise ValueError('Audio file could not be read.')
    duration = float(json.loads(probe.stdout).get('format',{}).get('duration',0))
    if not 0 < duration <= 900:
        temp.cleanup()
        raise ValueError('Audio must be between 0 and 15 minutes long.')
    return temp, path


def run_ffmpeg(args):
    result = subprocess.run(['ffmpeg','-nostdin','-v','error', *args], capture_output=True, timeout=180)
    if result.returncode:
        app.logger.warning('FFmpeg error: %s', result.stderr.decode(errors='replace')[-1000:])
        raise ValueError('Audio processing failed. Try another file.')


@app.post('/api/desuno')
def desuno():
    u = auth()
    if not u and not TRIAL:
        return fail('Sign in and verify your email first.', 401)
    if not limit('process:' + (str(u['id']) if u else request.remote_addr or 'anon'), 40 if TRIAL else 20, 3600):
        return fail('Too many requests. Try later.', 429)
    strength = request.form.get('strength', 'strong')
    settings = {'light':(0.25,-1.0,-0.5,-1.0,-0.6), 'medium':(0.48,-2.0,-1.0,-2.0,-1.2), 'strong':(0.72,-3.2,-1.6,-3.1,-2.0)}
    if strength not in settings:
        return fail('Invalid strength.')
    try:
        temp, path = audio_file()
    except (ValueError, subprocess.SubprocessError, OSError):
        return fail('Invalid audio file or audio exceeds 15 minutes.')
    with temp:
        metered = bool(u) and not TRIAL
        if metered:
            with db() as con:
                result = con.execute('UPDATE users SET credits=credits-1 WHERE id=? AND verified=1 AND credits>0', (u['id'],))
                if result.rowcount != 1:
                    return fail('No credits left.', 402)
        try:
            amount, shelf, presence, peak, top = settings[strength]
            filters = f'deesser=i={amount}:m=0.5:f=0.5,equalizer=f=3500:t=q:w=0.8:g={presence},equalizer=f=6300:t=q:w=1:g={peak},equalizer=f=10000:t=q:w=1.2:g={top},highshelf=f=7500:g={shelf},highshelf=f=14000:g=0.35'
            out = Path(temp.name) / 'processed.wav'
            run_ffmpeg(['-i',str(path),'-map','0:a:0','-vn','-af',filters,'-c:a','pcm_s16le','-y',str(out)])
            payload = out.read_bytes()
            if len(payload) <= 44:
                raise ValueError('Empty output')
        except Exception:
            if metered:
                with db() as con:
                    con.execute('UPDATE users SET credits=credits+1 WHERE id=?', (u['id'],))
            app.logger.exception('Processing failed; credit refunded')
            return fail('Processing failed. Please try again.' if TRIAL else 'Processing failed. Your credit was returned.', 500)
    return send_file(io.BytesIO(payload), mimetype='audio/wav', download_name='antislopy.wav')


@app.post('/api/encode')
def encode():
    u = auth()
    if not u and not TRIAL:
        return fail('Sign in first.', 401)
    if not limit('encode:' + (str(u['id']) if u else request.remote_addr or 'anon'), 60 if TRIAL else 30, 3600):
        return fail('Too many requests. Try later.', 429)
    bitrate = request.form.get('bitrate', '192')
    if bitrate not in ('96','128','192','256','320'):
        return fail('Invalid bitrate.')
    try:
        temp, path = audio_file()
        with temp:
            out = Path(temp.name) / 'output.mp3'
            run_ffmpeg(['-i',str(path),'-map','0:a:0','-vn','-c:a','libmp3lame','-b:a',bitrate+'k','-y',str(out)])
            payload = out.read_bytes()
        return send_file(io.BytesIO(payload), mimetype='audio/mpeg', download_name='antislopy.mp3')
    except (ValueError, subprocess.SubprocessError, OSError):
        return fail('Encoding failed.', 400)


@app.post('/api/checkout')
def checkout():
    u = auth()
    if not u:
        return fail('Sign in first.', 401)
    key, price = os.environ.get('STRIPE_SECRET_KEY'), os.environ.get('STRIPE_PRICE_ID')
    if not key or not price or not os.environ.get('STRIPE_WEBHOOK_SECRET'):
        return fail('Purchases are not configured yet.', 503)
    try:
        stripe.api_key = key
        checkout_session = stripe.checkout.Session.create(mode='subscription', line_items=[{'price':price,'quantity':1}],
            customer_email=u['email'], client_reference_id=str(u['id']),
            subscription_data={'metadata':{'user_id':str(u['id'])}},
            success_url=APP_URL+'/?checkout=success', cancel_url=APP_URL+'/?checkout=cancel')
        return jsonify(url=checkout_session.url)
    except stripe.StripeError:
        app.logger.exception('Checkout failed')
        return fail('Checkout is temporarily unavailable.', 503)


@app.post('/api/stripe/webhook')
def webhook():
    key, signing, price = os.environ.get('STRIPE_SECRET_KEY'), os.environ.get('STRIPE_WEBHOOK_SECRET'), os.environ.get('STRIPE_PRICE_ID')
    if not key or not signing or not price:
        return fail('Not configured', 503)
    stripe.api_key = key
    try:
        event = stripe.Webhook.construct_event(request.get_data(), request.headers.get('Stripe-Signature',''), signing)
    except (ValueError, stripe.SignatureVerificationError):
        return fail('Invalid signature', 400)
    if event['type'] != 'invoice.paid':
        return jsonify(ok=True)
    invoice = event['data']['object']
    # Retrieve the subscription from Stripe, not from client-controlled metadata.
    subscription_id = invoice.get('subscription') or (invoice.get('parent') or {}).get('subscription_details',{}).get('subscription')
    if not subscription_id:
        return jsonify(ok=True)
    try:
        sub = stripe.Subscription.retrieve(subscription_id)
        uid = int(sub['metadata']['user_id'])
        configured = any(item['price']['id'] == price for item in sub['items']['data'])
        if not configured or invoice.get('status') != 'paid':
            return jsonify(ok=True)
        credits = int(os.environ.get('MONTHLY_CREDITS', '30'))
        if credits < 1 or credits > 10000:
            raise ValueError('Invalid credit allocation')
        with db() as con:
            if not con.execute('SELECT 1 FROM users WHERE id=?', (uid,)).fetchone():
                return fail('User not found', 400)
            added = con.execute('INSERT OR IGNORE INTO fulfilled(invoice_id,user_id,credits,created) VALUES(?,?,?,?)', (invoice['id'],uid,credits,int(time.time())))
            if added.rowcount:
                con.execute('UPDATE users SET credits=credits+? WHERE id=?', (credits,uid))
    except (KeyError, ValueError, stripe.StripeError):
        app.logger.exception('Invoice fulfillment failed')
        return fail('Fulfillment failed', 500)
    return jsonify(ok=True)


if __name__ == '__main__':
    if not DEV:
        raise RuntimeError('Use a production WSGI server; see README.')
    app.run(host='127.0.0.1', port=8766, debug=False)
