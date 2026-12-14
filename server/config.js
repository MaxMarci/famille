'use strict';
const crypto = require('crypto');

const env = process.env;

const config = {
  port: Number(env.PORT) || 3000,
  publicUrl: (env.PUBLIC_URL || `http://localhost:${Number(env.PORT) || 3000}`).replace(/\/$/, ''),
  googleClientId: env.GOOGLE_CLIENT_ID || '',
  googleClientSecret: env.GOOGLE_CLIENT_SECRET || '',
  allowedEmails: (env.ALLOWED_EMAILS || 'maxime.marci@gmail.com,marion.marcillageon@gmail.com')
    .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
  sessionSecret: env.SESSION_SECRET || '',
  displayPassword: env.DISPLAY_PASSWORD || '',
  vapidSubject: env.VAPID_SUBJECT || 'mailto:admin@example.com',
  geminiApiKey: (env.GEMINI_API_KEY || '').trim(),
  geminiModel: (env.GEMINI_MODEL || '').trim() || 'gemini-3.8-flash',
  devLogin: env.DEV_LOGIN === '1' && env.NODE_ENV !== 'production',
  // Lezoux par défaut, pour la météo de l'écran
  latitude: Number(env.LATITUDE) || 45.8267,
  longitude: Number(env.LONGITUDE) || 3.3797,
  holidayLocation: env.HOLIDAY_LOCATION || 'Clermont-Ferrand',
  calendarSyncMinutes: Number(env.CALENDAR_SYNC_MINUTES) || 15,
};

if (!config.sessionSecret) {
  config.sessionSecret = crypto.randomBytes(32).toString('hex');
  console.warn('[config] SESSION_SECRET absent : secret aléatoire utilisé (les tablettes devront se reconnecter à chaque redémarrage)');
}
if (!config.displayPassword) console.warn('[config] DISPLAY_PASSWORD absent : seul un parent connecté peut voir l\'écran');

module.exports = config;
