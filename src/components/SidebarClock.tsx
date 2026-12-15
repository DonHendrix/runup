// Bottom of the sidebar: the date and time, local and Zulu.
import { useEffect, useState } from 'react';

export function SidebarClock() {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    // Tick on the minute, so the clock never lags.
    let t: ReturnType<typeof setTimeout>;
    const tick = () => {
      setNow(new Date());
      t = setTimeout(tick, 60_000 - (Date.now() % 60_000));
    };
    t = setTimeout(tick, 60_000 - (Date.now() % 60_000));
    return () => clearTimeout(t);
  }, []);

  const local = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
  const zulu = `${String(now.getUTCHours()).padStart(2, '0')}${String(now.getUTCMinutes()).padStart(2, '0')}Z`;
  const date = now.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, marginBottom: 12 }}>
      <span className="t-sm mut">{date}</span>
      <span className="t-sm num" style={{ fontWeight: 600 }}>{local} · {zulu}</span>
    </div>
  );
}
