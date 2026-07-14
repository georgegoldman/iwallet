require('dotenv').config();
const { Resend } = require('resend');

const resend = new Resend(process.env.RESEND_API_KEY);

resend.emails.send({
  from: 'iWallet <onboarding@resend.dev>',
  to: 'test@example.com',
  subject: 'Test',
  html: 'Test'
}).then(console.log).catch(console.error);
