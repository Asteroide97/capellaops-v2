export function entryFlow(hash) {
  if (hash === "#invitacion") return "employee";
  if (hash === "#recuperacion") return "reset";
  return "login";
}

export function deadlines(response, now) {
  const seconds = (value, fallback) => Number.isInteger(value) && value >= 0 ? value : fallback;
  return {
    expires: now + seconds(response.expires_in_seconds, 600) * 1000,
    resend: now + seconds(response.cooldown_seconds, 60) * 1000,
  };
}

export function remaining(deadline, now) {
  return Math.max(0, Math.ceil((deadline - now) / 1000));
}

export function displayTime(seconds) {
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}
