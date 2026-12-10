/* about.js — data & limitations */

import { $, resetState, toast, openModal } from '../core.js';

$('#resetAll').addEventListener('click', () => {
  openModal({
    kicker: 'RESET EXERCISE DATA',
    title: 'Reset everything to the opening baseline?',
    text: 'Stock quantities, request statuses, fleet assignments and the audit trail are restored to the starting state. Only this browser is affected.',
    confirm: 'Reset demo data',
    danger: true,
    onConfirm: () => {
      resetState();
      toast('Exercise baseline restored');
      setTimeout(() => window.location.reload(), 500);
    },
  });
});
