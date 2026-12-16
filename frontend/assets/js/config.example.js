/**
 * EventIntel External Integrations Configuration Template
 *
 * Copy to config.js and fill in your Firebase Realtime Database
 * and EmailJS identifiers.
 */
window.EVENTINTEL_CONFIG = {
  apiBaseUrl: '',
  showDemoCredentials: false,
  firebase: {
    apiKey: 'YOUR_FIREBASE_API_KEY',
    authDomain: 'YOUR_PROJECT.firebaseapp.com',
    databaseURL: 'https://YOUR_PROJECT-default-rtdb.firebaseio.com',
    projectId: 'YOUR_PROJECT_ID',
    storageBucket: 'YOUR_PROJECT.appspot.com',
    messagingSenderId: 'YOUR_SENDER_ID',
    appId: 'YOUR_APP_ID'
  },
  emailjs: {
    publicKey: 'YOUR_EMAILJS_PUBLIC_KEY',
    serviceId: 'YOUR_EMAILJS_SERVICE_ID',
    templateId: 'YOUR_CONFIRMATION_TEMPLATE_ID',
    reminderTemplateId: 'YOUR_REMINDER_TEMPLATE_ID'
  }
};
