
/**
 * EventIntel External Integrations & Runtime Configuration
 *
 * Firebase and EmailJS are optional.
 * REST API is used when these integrations are not configured.
 * Do not commit private secrets or production credentials.
 */

window.EVENTINTEL_CONFIG = {
  // Backend API URL
  apiBaseUrl: 'http://127.0.0.1:8080/api',

  // Keep demo credentials hidden
  showDemoCredentials: false,

  // Firebase settings (optional)
  firebase: {
    apiKey: '',
    authDomain: '',
    databaseURL: '',
    projectId: '',
    storageBucket: '',
    messagingSenderId: '',
    appId: ''
  },

  // EmailJS settings (optional)
  emailjs: {
    publicKey: '',
    serviceId: '',
    templateId: '',
    reminderTemplateId: ''
  }
};
