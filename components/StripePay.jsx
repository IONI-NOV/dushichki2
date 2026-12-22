'use client';
import { useEffect, useRef, useState } from 'react';
import { loadStripe } from '@stripe/stripe-js';

// Вградената платежна форма на Stripe – клиентът въвежда картата направо в сайта.
// Данните на картата отиват директно в Stripe (iframe от js.stripe.com), не минават през нас.
export default function StripePay({ publishableKey, clientSecret, total, onComplete, onBack }) {
  const box = useRef(null);
  const [err, setErr] = useState('');
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let checkout = null;
    let dead = false;
    (async () => {
      try {
        const stripe = await loadStripe(publishableKey, { locale: 'bg' });
        if (!stripe || dead) return;
        checkout = await stripe.createEmbeddedCheckoutPage({ clientSecret, onComplete });
        if (dead) { checkout.destroy(); return; }
        checkout.mount(box.current);
        setReady(true);
      } catch (e) {
        if (!dead) setErr('Формата за плащане не се зареди. Провери връзката и опитай пак.');
      }
    })();
    return () => { dead = true; if (checkout) checkout.destroy(); };
  }, [publishableKey, clientSecret]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      {/* кръгло копче „назад“ горе вляво – огледално на × горе вдясно */}
      <button type="button" className="cl bk" aria-label="Назад към поръчката" title="Назад към поръчката" onClick={onBack}>←</button>
      <h2 style={{ textAlign: 'center' }}>Плащане</h2>
      <p className="hint" style={{ marginBottom: 12 }}>Общо за плащане: <b>{total}</b>. Данните на картата отиват директно в Stripe – ние не ги виждаме.</p>
      {publishableKey.startsWith('pk_test_') && <p className="hint" style={{ marginBottom: 12 }}><b>Тестов режим:</b> използвай карта 4242 4242 4242 4242, произволна бъдеща дата и CVC. Истински пари не се теглят.</p>}
      {!ready && !err && <p className="hint">Зареждаме формата за плащане...</p>}
      <div ref={box} id="stripe-pay" style={{ minHeight: ready ? 0 : 200 }} />
      {err && <div className="er" role="alert">{err}</div>}
      <p style={{ textAlign: 'center', marginTop: 14 }}><button type="button" className="link" onClick={onBack}>← Обратно към поръчката</button></p>
    </>
  );
}
