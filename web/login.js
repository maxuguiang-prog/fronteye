/* Sign-in page: error message and the show/hide password button. The password itself is only checked on the server. */
"use strict";
const field = document.getElementById("password"), show = document.getElementById("show"), error = document.getElementById("error");
if (new URLSearchParams(location.search).get("error") === "1") {
  error.textContent = "That password isn't right. Please try again.";
  field.setAttribute("aria-invalid", "true");
  history.replaceState(null, "", "/login");
}
show.hidden = false;
show.onclick = () => {
  const on = field.type === "password";
  field.type = on ? "text" : "password";
  show.textContent = on ? "Hide" : "Show";
  show.setAttribute("aria-pressed", on);
};
