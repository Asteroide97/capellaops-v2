import { useEffect, useState } from "react";
import { deadlines, displayTime, remaining } from "../lib/verification";

export function useVerificationTime() {
  const [until, setUntil] = useState(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!until) return;
    const update = () => {
      const time = Date.now();
      setNow(time);
      if (time >= Math.max(until.expires, until.resend)) window.clearInterval(timer);
    };
    const timer = window.setInterval(update, 1000);
    window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, [until]);

  return {
    start(response) {
      const time = Date.now();
      setNow(time);
      setUntil(deadlines(response, time));
    },
    clear: () => setUntil(null),
    expires: until ? remaining(until.expires, now) : null,
    cooldown: until ? remaining(until.resend, now) : 0,
  };
}

export function VerificationTime({ clock }) {
  return <div className="security-note">
    <strong>{clock.expires === null ? "Usa el código del correo más reciente."
      : clock.expires === 0 ? "El tiempo estimado terminó. Puedes solicitar otro código."
      : <>Tiempo aproximado para verificar <span role="timer">{displayTime(clock.expires)}</span></>}</strong>
    <span>Si no llega, revisa el correo no deseado. Al recibir otro código, el anterior deja de funcionar.</span>
  </div>;
}
