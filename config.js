// Settings you may want to change. The equipment list itself is edited in the
// "Equipment" tab of the Google Sheet, not here.
window.SHOP_CONFIG = {
  // Optional: paste the Apps Script web app URL here so each iPad only needs
  // the passcode. Never put the passcode in this file: this site is public.
  apiUrl: 'https://script.google.com/macros/s/AKfycbwZGpbwSGxk0KL2jUH1ukP_YHYyYVaBow2P0rBdwmDowb9Tn4Udb7nhznccynn-uSL6ag/exec',

  // Each person picks exactly one of these when signing in.
  reasons: ['Stagecraft Course', 'Student Employee', 'Guest', 'Faculty/Staff'],

  // Staff should approve this wording. {equipment} becomes the selected tools.
  trainingStatement:
    'I certify that I have been trained to use the equipment I selected: {equipment}.',
  safetyStatement:
    'I certify that I understand the risks of working in the scene shop and will follow its safety standards at all times.',

  // The form clears itself after this many seconds without a touch.
  idleSeconds: 180
};
