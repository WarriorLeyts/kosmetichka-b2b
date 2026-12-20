"use client";

import { useState, useEffect, useRef, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { ChevronLeft, Eye, EyeOff, LockKeyhole } from "lucide-react";
import "./reset.css";

function Waves({ dark }: { dark: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = ref.current?.getContext("2d");
    if (!ctx) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let last = -Infinity;
    const draw = (time: number) => {
      if (!reduce.matches) frame = requestAnimationFrame(draw);
      if (time - last < 32) return;
      last = time;
      const a = time * Math.PI / 5000;
      const { sin } = Math;
      ctx.setTransform(3, 0, 0, 3, 0, 0);
      ctx.clearRect(0, 0, 360, 330);
      ctx.globalCompositeOperation = dark ? "screen" : "source-over";
      // Three translucent ribbons, each drawn from the same curves as the preview.
      for (let k = 0; k < 3; k++) {
        const u = a + k * 1.65;
        const shift = 42 * sin(u);
        const gradient = ctx.createLinearGradient(-45 + shift, 0, 400 + shift, 135);
        ["#8d30ff", "#ff8ccb", "#9546ec", "#ff53a3"].forEach((color, i) => gradient.addColorStop(i / 3, color));
        ctx.strokeStyle = gradient;
        ctx.lineWidth = 1.2;
        for (let line = 0; line <= 180; line++) {
          const t = line / 180;
          ctx.beginPath();
          ctx.moveTo(-20, 75 + k * 46 + 90 * t + 21 * sin(u));
          ctx.bezierCurveTo(
            100 + 27 * sin(a), 265 - k * 66 - 94 * t + 48 * sin(u - 1.6 + t),
            211 + 26 * sin(u - 1), 5 + k * 130 + 125 * t + 50 * sin(u - 3.1 + t * .7),
            385, 132 - k * 39 + 135 * t + 23 * sin(u - 4.7)
          );
          ctx.globalAlpha = (dark ? .036 : .095) + .47 * (1 - t) ** 24;
          ctx.stroke();
        }
      }
    };
    const restart = () => {
      cancelAnimationFrame(frame);
      last = -Infinity;
      if (!document.hidden) draw(0);
    };
    restart();
    reduce.addEventListener("change", restart);
    document.addEventListener("visibilitychange", restart);
    return () => {
      cancelAnimationFrame(frame);
      reduce.removeEventListener("change", restart);
      document.removeEventListener("visibilitychange", restart);
    };
  }, [dark]);
  return <canvas aria-hidden="true" ref={ref} width={1080} height={990} />;
}

function PasswordField({ label, value, change }: {
  label: string;
  value: string;
  change: (value: string) => void;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="login-field">
      <LockKeyhole size={19} />
      <input type={visible ? "text" : "password"} placeholder={label} aria-label={label}
        autoComplete="new-password" required minLength={6} value={value}
        onChange={event => change(event.target.value)} />
      <button type="button" aria-label={visible ? "Скрыть пароль" : "Показать пароль"}
        onClick={() => setVisible(!visible)}>
        {visible ? <EyeOff size={20} /> : <Eye size={20} />}
      </button>
    </div>
  );
}

function ResetPasswordForm() {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    const scheme = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => {
      let pref = "system";
      try {
        const saved = localStorage.getItem("kosmetichka-theme");
        if (saved) pref = saved.startsWith("{") ? JSON.parse(saved).state.pref : saved;
      } catch { /* use the device setting */ }
      setDark(pref === "dark" || (pref !== "light" && scheme.matches));
    };
    update();
    scheme.addEventListener("change", update);
    window.addEventListener("storage", update);
    return () => {
      scheme.removeEventListener("change", update);
      window.removeEventListener("storage", update);
    };
  }, []);
  const searchParams = useSearchParams();
  const token = searchParams.get("token") || "";

  const [password, setPassword] = useState("");
  const [passwordConfirm, setPasswordConfirm] = useState("");
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (loading || !token) return;
    setError("");

    if (password.length < 6) {
      setError("Пароль должен содержать не менее 6 символов");
      return;
    }
    if (password !== passwordConfirm) {
      setError("Пароли не совпадают");
      return;
    }

    setLoading(true);

    try {
      const res = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password, passwordConfirm }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error || "Произошла ошибка. Попробуйте позже.");
        return;
      }
      setDone(true);
    } catch {
      setError("Не удалось связаться с сервером. Попробуйте ещё раз.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="customer-login" data-dark={dark}>
      <div className="login-content">
        <div className="auth-sky"><Waves dark={dark} /></div>
        <a href="/login" aria-label="Назад" className="login-back"><ChevronLeft size={21} /></a>
        <div className="login-body">
          <div className="reset-logo">КОСМЕТ<span>И</span>ЧКА</div>
          {done || !token ? (
            <section className="auth-panel" role="status">
              <h1>{done ? "Пароль изменён" : "Ссылка недействительна"}</h1>
              <p>{done ? "Теперь вы можете войти с новым паролем." : "Запросите новую ссылку для смены пароля."}</p>
              {!done && <a href="/forgot">Получить ссылку</a>}
            </section>
          ) : (
            <form onSubmit={handleSubmit}>
              <h1>Новый пароль</h1>
              <p>Используйте не менее 6 символов</p>
              <PasswordField label="Новый пароль" value={password} change={setPassword} />
              <PasswordField label="Повторите пароль" value={passwordConfirm} change={setPasswordConfirm} />
              {error && <div role="alert">{error} <a href="/forgot">Запросить новую ссылку</a></div>}
              <button type="submit" disabled={loading}>{loading ? "Сохраняем…" : "Сохранить пароль"}</button>
            </form>
          )}
          <div className="login-register"><a href="/login">{done ? "Войти" : "Вернуться ко входу"}</a></div>
        </div>
      </div>
    </main>
  );
}

export default function ResetPasswordPage() {
  return <Suspense><ResetPasswordForm /></Suspense>;
}
