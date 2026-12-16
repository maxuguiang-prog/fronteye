// Dev-only test helpers for the cornea detector. Not loaded by the site.
window.T = (() => {
  const load = (u) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = u; });
  const PHONE = ["g003_1_normal.jpg", "g003_2_keratitis.jpg", "g003_3_conjunctivitis.jpg", "g003_4_pterygium.jpg",
    "g004_1_keratitis.jpg", "g004_2_keratitis.jpg", "g004_3_pterygium.jpg", "g004_4_pterygium.jpg", "g004_5_pterygium.jpg"];
  async function fresh() {
    const src = await (await fetch("eyetrack.js?t=" + Date.now())).text();
    return (new Function(src.replace("const EyeTrack =", "return ")))();
  }
  async function phone(E, draw = true) {
    let c, g;
    if (draw) {
      document.getElementById("vizc")?.remove();
      c = document.createElement("canvas"); c.id = "vizc"; c.width = 9 * 150; c.height = 150;
      c.style.cssText = "position:fixed;left:0;top:0;z-index:99;width:900px;background:#333"; document.body.appendChild(c); g = c.getContext("2d");
    }
    const out = [];
    for (const [k, f] of PHONE.entries()) {
      const im = await load("_test/" + f); const s = Math.min(im.width, im.height);
      const sx = (im.width - s) / 2, sy = (im.height - s) / 2;
      const q = E.analyse(im, sx, sy, s);
      if (draw) {
        g.drawImage(im, sx, sy, s, s, k * 150, 0, 150, 150);
        g.lineWidth = 3; g.strokeStyle = q.found ? "red" : "yellow"; g.beginPath(); g.arc(k * 150 + q.x * 150, q.y * 150, q.r * 150, 0, 7); g.stroke();
      }
      out.push(`${f.slice(0, 6)} found=${+q.found} r=${q.r.toFixed(2)} out=${Math.round(q.outside || 0)} focus=${Math.round(q.focus)} close=${+!!q.tooClose}`);
    }
    return out;
  }
  async function closeups(E, files) {
    const out = [];
    for (const f of files) {
      const im = await load("_test/" + f);
      // simulate holding the phone too close: view = square of 1.1 x cornea radius... use centre 45% of the image
      const s = Math.min(im.width, im.height) * 0.45, sx = (im.width - s) / 2, sy = (im.height - s) / 2;
      const q = E.analyse(im, sx, sy, s);
      out.push(`${f} found=${+q.found} r=${q.r?.toFixed(2)} close=${+!!q.tooClose}`);
    }
    return out;
  }
  return { fresh, phone, closeups, load };
})();
