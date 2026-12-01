const $ = (sel, el = document) => el.querySelector(sel);

async function getJSON(url, init) {
  const r = await fetch(url, { cache: 'no-store', ...init });
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  return r.json();
}

async function ptzStatus() {
  try {
    return await getJSON('/api/ptz/status');
  } catch (err) {
    return { available: false, reason: 'ติดต่อ API หมุนกล้องไม่ได้' };
  }
}

async function move(direction, note) {
  try {
    await getJSON('/api/ptz/move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ direction }),
    });
    note.hidden = true;
  } catch (err) {
    note.textContent = 'หมุนกล้องไม่สำเร็จ: ' + err.message;
    note.hidden = false;
  }
}

function streamUrl(stream) {
  // MSE over WebSocket works through Cloudflare Tunnel (WebRTC needs UDP to the home computer).
  return `/cam/stream.html?src=${encodeURIComponent(stream)}&mode=mse`;
}

async function main() {
  const status = $('#status');
  getJSON('/api/me').then((me) => { $('#me').textContent = me.email || ''; }).catch(() => {});

  let cams;
  try {
    cams = await getJSON('/api/cameras');
  } catch (err) {
    status.textContent = 'โหลดรายการกล้องไม่ได้: ' + err.message;
    return;
  }
  if (!cams.length) {
    status.textContent = 'ยังไม่มีกล้องในระบบ';
    return;
  }
  status.remove();

  const ptz = cams.some((c) => c.has_ptz) ? await ptzStatus() : null;
  const tpl = $('#cam-tpl');

  for (const cam of cams) {
    const el = tpl.content.firstElementChild.cloneNode(true);
    $('h2', el).textContent = cam.name;
    const iframe = $('iframe', el);
    iframe.title = cam.name;
    iframe.src = streamUrl(cam.stream_name);
    $('.reload', el).addEventListener('click', () => { iframe.src = streamUrl(cam.stream_name); });

    const note = $('.ptz-note', el);
    if (cam.has_ptz && ptz?.available) {
      const pad = $('.ptz', el);
      pad.hidden = false;
      pad.addEventListener('click', (e) => {
        const dir = e.target.closest('button')?.dataset.dir;
        if (dir) move(dir, note);
      });
    } else if (cam.has_ptz && ptz) {
      note.textContent = 'ปุ่มหมุนกล้องยังใช้ไม่ได้: ' + (ptz.reason || 'ยังไม่ได้ตั้งค่า');
      note.hidden = false;
    }
    $('#cams').append(el);
  }
}

main();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
