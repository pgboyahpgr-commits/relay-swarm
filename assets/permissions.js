/* permissions.js — opt-in browser capabilities. Nothing is requested on load. */

import { openModal, toast, log } from './core.js';

const geoState = { value: 'not-asked' };

const notifState = () => (!('Notification' in window) ? 'unsupported' : Notification.permission);

function stateLabel(s) {
  return { granted: 'ALLOWED', denied: 'BLOCKED', 'not-asked': 'NOT ASKED', unsupported: 'UNAVAILABLE' }[s] || 'UNKNOWN';
}
function stateClass(s) {
  return 'permission-state ' + (s === 'granted' ? 'enabled' : s === 'denied' ? 'denied' : '');
}

export function openPermissionCenter(mapApi = null) {
  openModal({
    kicker: 'SITE PERMISSIONS · OPT-IN ONLY',
    title: 'Browser permissions',
    text: 'Relay asks only when you choose an action. Both permissions stay under your browser’s control and can be revoked at any time.',
    confirm: 'Done',
    summary: `<div class="permission-center">
      <div class="permission-card">
        <div>
          <b>Desktop alerts</b>
          <p>Show an OS notification when a new hazard signal arrives or a plan is waiting for review. Works while this tab is open — background Web Push is not configured.</p>
        </div>
        <span id="notifState" class="${stateClass(notifState())}">${stateLabel(notifState())}</span>
        <div class="permission-action"><button class="btn sm" type="button" id="notifBtn">Enable desktop alerts</button></div>
        <p class="permission-note" id="notifNote">No notification permission has been requested yet.</p>
      </div>
      <div class="permission-card">
        <div>
          <b>Device location</b>
          <p>Centres the map on your position, once. Coordinates stay in page memory, are never sent to Relay’s API and are never stored.</p>
        </div>
        <span id="geoState" class="${stateClass(geoState.value)}">${stateLabel(geoState.value)}</span>
        <div class="permission-action">
          <button class="btn sm" type="button" id="geoBtn">Use my location once</button>
          <button class="btn sm ghost" type="button" id="geoClear">Remove pin</button>
        </div>
        <p class="permission-note" id="geoNote">No device location has been requested.</p>
      </div>
      <p class="permission-note">Geolocation requires HTTPS or localhost. Map tile requests reveal the viewed area to OpenStreetMap tile servers regardless of these settings.</p>
    </div>`,
    onMount: (m) => {
      const nBtn = m.querySelector('#notifBtn');
      const nNote = m.querySelector('#notifNote');
      nBtn.textContent = notifState() === 'granted' ? 'Send a test alert' : notifState() === 'denied' ? 'How to allow alerts' : 'Enable desktop alerts';

      nBtn.onclick = async () => {
        if (!('Notification' in window)) { toast('This browser has no Notification API', 'warn'); return; }
        if (Notification.permission === 'denied') {
          nNote.textContent = 'Alerts are blocked for this site. Use the address-bar site controls → Notifications → Allow, then reload. Relay cannot override this.';
          return;
        }
        if (Notification.permission === 'granted') {
          new Notification('Relay · test alert', { body: 'Desktop alerts are enabled for this dashboard.' });
          toast('Test alert sent');
          return;
        }
        const res = await Notification.requestPermission();
        m.querySelector('#notifState').textContent = stateLabel(res);
        m.querySelector('#notifState').className = stateClass(res);
        nBtn.textContent = res === 'granted' ? 'Send a test alert' : 'Enable desktop alerts';
        nNote.textContent = res === 'granted'
          ? 'Enabled on this device. Revoke it any time in browser site settings.'
          : 'Permission was not granted. You can change it in the address-bar site controls.';
      };

      const gBtn = m.querySelector('#geoBtn');
      const gNote = m.querySelector('#geoNote');
      gBtn.textContent = geoState.value === 'denied' ? 'How to allow location' : 'Use my location once';

      gBtn.onclick = () => {
        if (!navigator.geolocation) { toast('Geolocation is not available here', 'warn'); return; }
        if (!window.isSecureContext) { toast('Location needs HTTPS or localhost', 'warn'); return; }
        if (geoState.value === 'denied') {
          gNote.textContent = 'Location is blocked for this site. Use the address-bar site controls → Location → Allow, then retry.';
          return;
        }
        gNote.textContent = 'Requesting location…';
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            geoState.value = 'granted';
            const { latitude: lat, longitude: lon } = pos.coords;
            m.querySelector('#geoState').textContent = 'ALLOWED';
            m.querySelector('#geoState').className = stateClass('granted');
            gNote.textContent = `Centred on ${lat.toFixed(3)}, ${lon.toFixed(3)} — held in this page only.`;
            mapApi?.showUser?.(lat, lon);
            log('Commander', 'opted in to a one-time device location to centre the map', 'info');
            toast('Map centred on your location');
          },
          (err) => {
            geoState.value = err.code === 1 ? 'denied' : 'unsupported';
            m.querySelector('#geoState').textContent = stateLabel(geoState.value);
            m.querySelector('#geoState').className = stateClass(geoState.value);
            gNote.textContent = err.code === 1
              ? 'Permission was denied. Change it in the address-bar site controls.'
              : err.code === 2 ? 'The device could not determine a position.' : 'The location request timed out.';
          },
          { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 },
        );
      };

      m.querySelector('#geoClear').onclick = () => {
        mapApi?.clearUser?.();
        geoState.value = 'not-asked';
        m.querySelector('#geoState').textContent = 'NOT ASKED';
        m.querySelector('#geoState').className = stateClass('not-asked');
        gNote.textContent = 'Map pin removed.';
        toast('Location pin removed');
      };
    },
  });
}

export function notify(title, body) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  try { new Notification(title, { body, tag: 'relay-ops' }); } catch { /* ignore */ }
}
