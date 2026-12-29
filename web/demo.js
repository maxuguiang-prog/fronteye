/* FrontEye public demo. Shows the model's real output (captured from the app) on two sample photos.
 * No model download and no camera: a fast, safe, illustrative demo. DOM built with createElement/textContent
 * only, so it obeys the site's strict Content-Security-Policy (Trusted Types, no inline scripts or styles). */
"use strict";

// Real output of the app's model on these photos (two "counted" conditions shown; eight others are experimental).
var SAMPLES = [
  {
    id: "clear", img: "samples/eye-clear.jpg", label: "Example A",
    cls: "ok", head: "No sign of infection or pterygium found",
    why: "Checked 5 views of one photo. Neither counted condition was seen in enough of them.",
    bars: [
      { name: "Corneal infection (keratitis)", pct: 3, flag: false },
      { name: "Pterygium", pct: 1, flag: false }
    ]
  },
  {
    id: "pterygium", img: "samples/eye-pterygium.jpg", label: "Example B",
    cls: "soon", head: "Signs worth an eye exam",
    why: "Pterygium: seen in 4 of 5 views of one photo.",
    bars: [
      { name: "Pterygium", pct: 43, flag: true },
      { name: "Corneal infection (keratitis)", pct: 3, flag: false }
    ]
  }
];
var EXP_NOTE = "Eight more conditions (cataract, corneal scar, red eye, and others) are experimental in the model and are never counted as a finding.";

function el(tag, cls, text) {
  var e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function show(s) {
  document.querySelectorAll(".card").forEach(function (c) { c.classList.toggle("on", c.dataset.id === s.id); });
  var panel = document.getElementById("panel");
  panel.hidden = false;

  document.getElementById("shotImg").src = s.img;
  document.getElementById("shotImg").alt = "Sample eye — " + s.label;

  var v = document.getElementById("verdict");
  v.className = "verdict " + s.cls;
  v.textContent = s.head;

  document.getElementById("why").textContent = s.why;

  var bars = document.getElementById("bars");
  bars.replaceChildren();
  s.bars.forEach(function (b) {
    var wrap = el("div", "bar" + (b.flag ? " flag" : ""));
    var row = el("div", "row");
    row.appendChild(el("span", null, b.name + (b.flag ? "  \u25CF flagged" : "")));
    row.appendChild(el("span", null, b.pct + "%"));
    var track = el("div", "track");
    var fill = el("div", "fill");
    fill.style.width = Math.min(100, Math.sqrt(b.pct / 100) * 100) + "%"; // sqrt scale, as in the app
    track.appendChild(fill);
    wrap.appendChild(row);
    wrap.appendChild(track);
    bars.appendChild(wrap);
  });

  document.getElementById("expNote").textContent = EXP_NOTE;
  panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function build() {
  var g = document.getElementById("gallery");
  SAMPLES.forEach(function (s) {
    var card = el("button", "card");
    card.type = "button";
    card.dataset.id = s.id;
    var img = el("img");
    img.src = s.img;
    img.alt = "Sample eye — " + s.label;
    img.loading = "lazy";
    card.appendChild(img);
    card.appendChild(el("div", "lab", s.label));
    card.addEventListener("click", function () { show(s); });
    g.appendChild(card);
  });
}

build();
