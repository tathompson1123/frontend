import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Monitor, Lock } from 'lucide-react';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001';

// Landing page for the "dashboard access" invite email: set a password, land in the dashboard.
export default function StaffInvitePage() {
  const [params] = useSearchParams();
  const token = params.get('token');
  const navigate = useNavigate();
  const [info, setInfo] = useState(null);
  const [error, setError] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) return;
    fetch(`${API_URL}/api/staff-auth/invite-info/${encodeURIComponent(token)}`)
      .then(r => r.json())
      .then(d => (d.error ? setError(d.error) : setInfo(d)))
      .catch(() => setError('Unable to verify this invite'));
  }, [token]);

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (password.length < 8) return setError('Password must be at least 8 characters');
    if (password !== confirm) return setError('Passwords do not match');
    setBusy(true);
    try {
      const res = await fetch(`${API_URL}/api/staff-auth/accept-invite`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not set up your login');
      localStorage.setItem('token', data.token);
      localStorage.setItem('user', JSON.stringify(data.user));
      navigate('/dashboard', { replace: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const shell = (children) => (
    <div className="min-h-screen bg-gradient-to-br from-amber-50 via-white to-orange-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-xl p-8 max-w-md w-full">{children}</div>
    </div>
  );

  if (!token) return shell(<p className="text-center text-gray-600">This invite link is missing its code. Use the link from your email.</p>);
  if (error && !info) {
    return shell(
      <div className="text-center">
        <h1 className="text-xl font-bold text-gray-900 mb-2">Invite invalid or expired</h1>
        <p className="text-gray-500 mb-3">{error}</p>
        <p className="text-sm text-gray-400">Ask the business owner to resend your invite. If you've already set a password, sign in from the SORCE home page.</p>
      </div>
    );
  }
  if (!info) return shell(<p className="text-center text-gray-500">Checking your invite…</p>);

  return shell(
    <>
      <div className="text-center mb-6">
        <div className="w-16 h-16 bg-gradient-to-br from-amber-500 to-orange-600 rounded-2xl flex items-center justify-center mx-auto mb-4 shadow-lg">
          <Monitor className="w-8 h-8 text-white" />
        </div>
        <h1 className="text-2xl font-bold text-gray-900 mb-1">Welcome to {info.businessName}</h1>
        <p className="text-gray-500 text-sm">Hi {info.name} — create a password for your dashboard login.</p>
        <p className="text-xs text-gray-400 mt-1">{info.email}</p>
      </div>
      <form onSubmit={submit} className="space-y-3">
        <div className="relative">
          <Lock className="w-4 h-4 text-gray-400 absolute left-3 top-3.5" />
          <input type="password" autoComplete="new-password" placeholder="Password (8+ characters)" value={password}
            onChange={e => setPassword(e.target.value)}
            className="w-full pl-10 pr-4 py-3 border-2 border-gray-200 rounded-lg focus:border-amber-500 focus:outline-none" />
        </div>
        <div className="relative">
          <Lock className="w-4 h-4 text-gray-400 absolute left-3 top-3.5" />
          <input type="password" autoComplete="new-password" placeholder="Confirm password" value={confirm}
            onChange={e => setConfirm(e.target.value)}
            className="w-full pl-10 pr-4 py-3 border-2 border-gray-200 rounded-lg focus:border-amber-500 focus:outline-none" />
        </div>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <button type="submit" disabled={busy}
          className="w-full py-3 bg-gradient-to-r from-amber-500 to-orange-600 text-white font-semibold rounded-xl hover:shadow-lg disabled:opacity-60">
          {busy ? 'Setting up…' : 'Create login & open dashboard'}
        </button>
      </form>
    </>
  );
}
