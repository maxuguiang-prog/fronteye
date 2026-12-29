/* FrontEye public demo. Shows the model's REAL output (captured from the app) on two sample photos.
 * No model download and no camera. DOM is built with createElement/textContent only, so it obeys the
 * site's strict Content-Security-Policy (Trusted Types, no inline scripts or styles). */
"use strict";

var SAMPLES = [
  {
    "id": "clear",
    "img": "samples/eye-clear.jpg",
    "label": "Example A — a clear eye",
    "cls": "ok",
    "head": "No sign of infection or pterygium found",
    "body": "This check misses about one in three, so it does not rule them out. Other conditions are not reliably checked. See an eye doctor if you have symptoms.",
    "why": "Checked 5 views of one photo. Neither condition was seen in enough of them.",
    "bars": [
      {
        "name": "Corneal infection (keratitis / ulcer)",
        "blurb": "White or grey spot or haze on the cornea, often with redness",
        "val": "3%",
        "fill": "17.945%",
        "thr": "44.7214%",
        "flag": false,
        "urgent": true,
        "exp": false
      },
      {
        "name": "Pterygium",
        "blurb": "Wedge of tissue growing from the white of the eye onto the cornea",
        "val": "1%",
        "fill": "9.66051%",
        "thr": "44.7214%",
        "flag": false,
        "urgent": false,
        "exp": false
      },
      {
        "name": "Corneal scar / opacity",
        "blurb": "Permanent white mark on the cornea",
        "val": "3%",
        "fill": "17.9009%",
        "thr": "44.7214%",
        "flag": false,
        "urgent": false,
        "exp": true
      },
      {
        "name": "Corneal dystrophy / degeneration",
        "blurb": "Inherited or age-related deposits or clouding in the cornea",
        "val": "3%",
        "fill": "17.478%",
        "thr": "44.7214%",
        "flag": false,
        "urgent": false,
        "exp": true
      },
      {
        "name": "Growth, cyst or pigmented spot",
        "blurb": "Nevus (freckle), cyst or tumour on the cornea or conjunctiva",
        "val": "11%",
        "fill": "33.7797%",
        "thr": "90.6127%",
        "flag": false,
        "urgent": false,
        "exp": true
      },
      {
        "name": "Subconjunctival haemorrhage",
        "blurb": "Bright red patch of blood under the clear surface layer",
        "val": "2%",
        "fill": "15.5273%",
        "thr": "44.7214%",
        "flag": false,
        "urgent": false,
        "exp": true
      },
      {
        "name": "Cataract",
        "blurb": "Cloudy lens behind the pupil",
        "val": "3%",
        "fill": "16.2182%",
        "thr": "48.5653%",
        "flag": false,
        "urgent": false,
        "exp": true
      },
      {
        "name": "Lens implant or dislocated lens",
        "blurb": "Artificial lens after cataract surgery, or a lens out of position",
        "val": "2%",
        "fill": "14.4099%",
        "thr": "44.7214%",
        "flag": false,
        "urgent": false,
        "exp": true
      },
      {
        "name": "Red eye (conjunctival injection)",
        "blurb": "Redness of the white of the eye, e.g. conjunctivitis or irritation",
        "val": "1%",
        "fill": "9.84269%",
        "thr": "44.7214%",
        "flag": false,
        "urgent": false,
        "exp": true
      },
      {
        "name": "Pinguecula",
        "blurb": "Yellowish bump on the white of the eye, beside the cornea",
        "val": "1%",
        "fill": "11.9982%",
        "thr": "77.7625%",
        "flag": false,
        "urgent": false,
        "exp": true
      }
    ]
  },
  {
    "id": "pterygium",
    "img": "samples/eye-pterygium.jpg",
    "label": "Example B — a pterygium",
    "cls": "soon",
    "head": "Signs worth an eye exam",
    "body": "Possible: Pterygium. This is a prompt to get the eye checked, not a diagnosis. An eye doctor's examination overrides it.",
    "why": "Pterygium: seen in 4 of 5 views of one photo.",
    "bars": [
      {
        "name": "Pterygium",
        "blurb": "Wedge of tissue growing from the white of the eye onto the cornea",
        "val": "43%",
        "fill": "65.4291%",
        "thr": "44.7214%",
        "flag": true,
        "urgent": false,
        "exp": false
      },
      {
        "name": "Corneal infection (keratitis / ulcer)",
        "blurb": "White or grey spot or haze on the cornea, often with redness",
        "val": "3%",
        "fill": "16.86%",
        "thr": "44.7214%",
        "flag": false,
        "urgent": true,
        "exp": false
      },
      {
        "name": "Corneal scar / opacity",
        "blurb": "Permanent white mark on the cornea",
        "val": "13%",
        "fill": "36.165%",
        "thr": "44.7214%",
        "flag": false,
        "urgent": false,
        "exp": true
      },
      {
        "name": "Lens implant or dislocated lens",
        "blurb": "Artificial lens after cataract surgery, or a lens out of position",
        "val": "7%",
        "fill": "26.5361%",
        "thr": "44.7214%",
        "flag": false,
        "urgent": false,
        "exp": true
      },
      {
        "name": "Corneal dystrophy / degeneration",
        "blurb": "Inherited or age-related deposits or clouding in the cornea",
        "val": "4%",
        "fill": "18.7655%",
        "thr": "44.7214%",
        "flag": false,
        "urgent": false,
        "exp": true
      },
      {
        "name": "Cataract",
        "blurb": "Cloudy lens behind the pupil",
        "val": "4%",
        "fill": "18.8147%",
        "thr": "48.5653%",
        "flag": false,
        "urgent": false,
        "exp": true
      },
      {
        "name": "Subconjunctival haemorrhage",
        "blurb": "Bright red patch of blood under the clear surface layer",
        "val": "2%",
        "fill": "14.4747%",
        "thr": "44.7214%",
        "flag": false,
        "urgent": false,
        "exp": true
      },
      {
        "name": "Pinguecula",
        "blurb": "Yellowish bump on the white of the eye, beside the cornea",
        "val": "6%",
        "fill": "25.051%",
        "thr": "77.7625%",
        "flag": false,
        "urgent": false,
        "exp": true
      },
      {
        "name": "Growth, cyst or pigmented spot",
        "blurb": "Nevus (freckle), cyst or tumour on the cornea or conjunctiva",
        "val": "7%",
        "fill": "25.997%",
        "thr": "90.6127%",
        "flag": false,
        "urgent": false,
        "exp": true
      },
      {
        "name": "Red eye (conjunctival injection)",
        "blurb": "Redness of the white of the eye, e.g. conjunctivitis or irritation",
        "val": "1%",
        "fill": "9.55572%",
        "thr": "44.7214%",
        "flag": false,
        "urgent": false,
        "exp": true
      }
    ]
  }
];

function el(tag, cls, text) {
  var e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function barNode(b) {
  var bar = el("div", "bar" + (b.flag ? " flag" : "") + (b.urgent ? " urgent" : ""));
  var name = el("div", "name");
  name.appendChild(document.createTextNode(b.name + (b.flag ? " \u25CF" : "")));
  if (b.exp) { name.appendChild(document.createTextNode(" ")); name.appendChild(el("em", null, "experimental, not counted")); }
  name.appendChild(document.createElement("br"));
  name.appendChild(el("small", null, b.blurb));
  var val = el("div", "val", b.val);
  var track = el("div", "track");
  var fill = el("div", "fill"); fill.style.width = b.fill;
  var thr = el("div", "thr"); thr.title = "threshold"; thr.style.left = b.thr;
  track.appendChild(fill); track.appendChild(thr);
  bar.appendChild(name); bar.appendChild(val); bar.appendChild(track);
  return bar;
}

function show(s) {
  document.querySelectorAll(".sample").forEach(function (c) { c.classList.toggle("on", c.dataset.id === s.id); });
  document.getElementById("resultCard").hidden = false;

  var img = document.getElementById("shotImg");
  img.src = s.img; img.alt = "Sample eye \u2014 " + s.label;

  var tri = document.getElementById("triage");
  tri.className = "triage " + s.cls;
  tri.replaceChildren(el("h3", null, s.head), el("p", null, s.body), el("p", "why", s.why));

  var bars = document.getElementById("bars");
  bars.replaceChildren.apply(bars, s.bars.map(barNode));

  document.getElementById("resultCard").scrollIntoView({ behavior: "smooth", block: "start" });
}

function build() {
  var g = document.getElementById("gallery");
  SAMPLES.forEach(function (s) {
    var card = el("button", "sample");
    card.type = "button"; card.dataset.id = s.id;
    var img = el("img"); img.src = s.img; img.alt = "Sample eye \u2014 " + s.label; img.loading = "lazy";
    card.appendChild(img);
    card.appendChild(el("span", "lab", s.label));
    card.addEventListener("click", function () { show(s); });
    g.appendChild(card);
  });
}

build();
