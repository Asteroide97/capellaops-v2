const website = "https://www.capellaops.com";
let sent;

// Called only after the server confirms an owner registration. No API payload
// or account identifier crosses origins. The website checks consent again.
export function notifyVerifiedSignup() {
  try {
    if (window.location.origin !== "https://app.capellaops.com" ||
        window.location.pathname !== "/registro" ||
        navigator.doNotTrack === "1" || navigator.globalPrivacyControl) return;
    const ref = new URLSearchParams(window.location.hash.slice(1)).get("ref");
    if (!ref || ref === sent || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(ref)) return;
    sent = ref;
    const frame = document.createElement("iframe");
    frame.hidden = true;
    frame.title = "Confirmación de registro";
    frame.referrerPolicy = "no-referrer";
    frame.src = website + "/medicion/alta";
    function ready(event) {
      if (event.origin !== website || event.source !== frame.contentWindow ||
          event.data !== "capella:ready") return;
      window.removeEventListener("message", ready);
      frame.contentWindow?.postMessage({type:"capella:verified", ref}, website);
    }
    window.addEventListener("message", ready);
    window.setTimeout(() => {
      window.removeEventListener("message", ready);
      frame.remove();
    }, 15000);
    document.body.appendChild(frame);
  } catch { /* Measurement is optional and must not interfere with sign-in. */ }
}
