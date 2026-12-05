import io, math, os, struct, tempfile, unittest, wave
from unittest.mock import patch
os.environ['APP_ENV']='development'
os.environ['TRIAL_MODE']='0'
os.environ['DEV_SHOW_VERIFY_LINK']='1'
os.environ['ANTISLOPY_DB']=os.path.join(tempfile.gettempdir(),'antislopy-test-suite.sqlite3')
if os.path.exists(os.environ['ANTISLOPY_DB']): os.remove(os.environ['ANTISLOPY_DB'])
import server

def sample():
    out=io.BytesIO()
    with wave.open(out,'wb') as w:
        w.setparams((1,2,44100,44100,'NONE','not compressed'))
        w.writeframes(b''.join(struct.pack('<h', int(5000*math.sin(2*math.pi*400*i/44100)+3500*math.sin(2*math.pi*8000*i/44100))) for i in range(44100)))
    return out.getvalue()

class Workflow(unittest.TestCase):
    def test_account_metering_conversion_and_refund(self):
        c=server.app.test_client(); csrf=c.get('/api/session').json['csrf']; h={'X-CSRF-Token':csrf}
        self.assertEqual(c.post('/api/desuno',headers=h).status_code,401)
        reg=c.post('/api/register',json={'email':'qa@example.test','password':'correct-horse-battery'},headers=h)
        self.assertEqual(reg.status_code,200); self.assertIn('dev_verify_link',reg.json)
        self.assertEqual(c.get(reg.json['dev_verify_link']).status_code,200)
        login=c.post('/api/login',json={'email':'qa@example.test','password':'correct-horse-battery'},headers=h)
        self.assertEqual(login.status_code,200); self.assertEqual(login.json['user']['credits'],2); h={'X-CSRF-Token':login.json['csrf']}
        def process(): return c.post('/api/desuno',data={'file':(io.BytesIO(sample()),'a.wav'),'strength':'strong'},headers=h,content_type='multipart/form-data')
        with patch.object(server,'run_ffmpeg',side_effect=ValueError('forced')): self.assertEqual(process().status_code,500)
        self.assertEqual(c.get('/api/session').json['user']['credits'],2)
        result=process(); self.assertEqual(result.status_code,200); self.assertEqual(result.data[:4],b'RIFF')
        self.assertEqual(c.get('/api/session').json['user']['credits'],1)
        mp3=c.post('/api/encode',data={'file':(io.BytesIO(result.data),'a.wav'),'bitrate':'128'},headers=h,content_type='multipart/form-data')
        self.assertEqual(mp3.status_code,200); self.assertGreater(len(mp3.data),1000)
        self.assertEqual(process().status_code,200); self.assertEqual(process().status_code,402)
        self.assertEqual(c.get('/api/session').json['user']['credits'],0)
        self.assertEqual(c.post('/api/checkout',json={},headers=h).status_code,503)
        self.assertEqual(c.post('/api/desuno',headers={'X-CSRF-Token':'fake'}).status_code,403)
        self.assertEqual(c.get('/server.py').status_code,404)

    def test_stripe_invoice_fulfilled_once(self):
        c=server.app.test_client(); csrf=c.get('/api/session').json['csrf']; h={'X-CSRF-Token':csrf}
        reg=c.post('/api/register',json={'email':'billing@example.test','password':'correct-horse-battery'},headers=h)
        c.get(reg.json['dev_verify_link'])
        login=c.post('/api/login',json={'email':'billing@example.test','password':'correct-horse-battery'},headers=h)
        uid=login.json['user']['id']
        event={'type':'invoice.paid','data':{'object':{'id':'in_test_1','status':'paid','subscription':'sub_test'}}}
        subscription={'metadata':{'user_id':str(uid)},'items':{'data':[{'price':{'id':'price_test'}}]}}
        config={'STRIPE_SECRET_KEY':'sk_test_fake','STRIPE_WEBHOOK_SECRET':'whsec_fake','STRIPE_PRICE_ID':'price_test','MONTHLY_CREDITS':'30'}
        with patch.dict(os.environ, config):
            self.assertEqual(c.post('/api/stripe/webhook',data=b'{}',headers={'Stripe-Signature':'invalid'}).status_code,400)
        with patch.dict(os.environ, config), patch.object(server.stripe.Webhook,'construct_event',return_value=event), patch.object(server.stripe.Subscription,'retrieve',return_value=subscription):
            self.assertEqual(c.post('/api/stripe/webhook',data=b'{}').status_code,200)
            self.assertEqual(c.post('/api/stripe/webhook',data=b'{}').status_code,200)
        self.assertEqual(c.get('/api/session').json['user']['credits'],32)

if __name__=='__main__': unittest.main()
