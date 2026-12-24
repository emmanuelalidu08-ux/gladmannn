import React, { useState } from 'react';
import { ArrowLeft, ExternalLink, KeyRound, ShieldCheck } from 'lucide-react';
import { api } from '../lib/api';
import { formatRoleLabel, getUserGroupDescription } from '../lib/format';
import type { StaffRole, StaffUser, SupervisorUnit } from '../types/hotel';

interface StaffLoginProps {
  onSuccess: (user: StaffUser) => void;
  onBackToPublic: () => void;
}

const USER_GROUP_ACCOUNTS: Array<{
  staffCode: string;
  name: string;
  userGroup: StaffRole;
  supervisorUnit?: SupervisorUnit;
  department?: string;
  salesPoint?: string;
  username: string;
  station: string;
}> = [
  {
    staffCode: 'GLM-SA-01',
    name: 'Adaobi Okafor',
    userGroup: 'Super Administrator',
    username: 'superadmin',
    station: 'Group Governance, Multi-Branch & Security',
  },
  {
    staffCode: 'GLM-MD-01',
    name: 'Chief Oladipo Adebayo',
    userGroup: 'Managing Director',
    username: 'md',
    station: 'Executive Financials & Group Oversight',
  },
  {
    staffCode: 'GLM-GM-01',
    name: 'Amina Mohammed',
    userGroup: 'General Manager',
    username: 'gm',
    station: 'Group Operations & Service Delivery',
  },
  {
    staffCode: 'GLM-AD-01',
    name: 'Folake Balogun',
    userGroup: 'Administrator',
    username: 'admin',
    station: 'Finance, Approvals & Room Rates',
  },
  {
    staffCode: 'GLM-AU-01',
    name: 'Chukwudi Nnamdi',
    userGroup: 'Auditor',
    username: 'auditor',
    station: 'Internal Audit & Write-Off Approvals',
  },
  {
    staffCode: 'GLM-CC-01',
    name: 'Kikelomo Adesina',
    userGroup: 'Cost Control',
    username: 'costcontrol',
    station: 'R&B Recipe Costing & Market Lists',
  },
  {
    staffCode: 'GLM-SV-04',
    name: 'Uchechi Eze',
    userGroup: 'Supervisor',
    supervisorUnit: 'Front Desk & Rooms',
    username: 'frontdesk.sup',
    station: 'Front Desk, Events/Halls & Branch Transfers',
  },
  {
    staffCode: 'GLM-SV-03',
    name: 'Tunde Ogunleye',
    userGroup: 'Supervisor',
    supervisorUnit: 'Restaurant & Bar POS',
    username: 'pos.sup',
    station: 'Restaurant & Bar POS Unit',
  },
  {
    staffCode: 'GLM-SV-02',
    name: 'Bamidele Yusuf',
    userGroup: 'Supervisor',
    supervisorUnit: 'Laundry Desk',
    username: 'laundry.sup',
    station: 'Laundry Desk Unit',
  },
  {
    staffCode: 'GLM-SV-01',
    name: 'Ngozi Nwosu',
    userGroup: 'Supervisor',
    supervisorUnit: 'Housekeeping',
    username: 'supervisor',
    station: 'Housekeeping & Room Turnover Unit',
  },
  {
    staffCode: 'GLM-SV-08',
    name: 'Engr. Tunde Bakare',
    userGroup: 'Supervisor',
    supervisorUnit: 'Maintenance & Utilities',
    username: 'maintenance.sup',
    station: 'Electricity, Cooking Gas, Generator Fuel & Repairs',
  },
  {
    staffCode: 'GLM-RC-01',
    name: 'Chinedu Eze',
    userGroup: 'Receptionist',
    department: 'Front Desk',
    salesPoint: 'Front Desk',
    username: 'reception',
    station: 'Front Desk, Extensions, Corporate & RFID',
  },
  {
    staffCode: 'GLM-RC-03',
    name: 'Halima Bello',
    userGroup: 'Receptionist',
    department: 'Laundry',
    salesPoint: 'Laundry Desk',
    username: 'laundry.reception',
    station: 'Laundry Desk Reception, Garment Tracking & Billing',
  },
  {
    staffCode: 'GLM-WT-01',
    name: 'Toluwanimi Adeyemi',
    userGroup: 'Waiter',
    department: 'Restaurant',
    salesPoint: 'Main Restaurant',
    username: 'waiter',
    station: 'Main Restaurant POS (under R&B Supervisor)',
  },
  {
    staffCode: 'GLM-WT-02',
    name: 'Samuel Osei',
    userGroup: 'Waiter',
    department: 'Bar',
    salesPoint: 'Sky Lounge Bar',
    username: 'waiter.bar',
    station: 'Sky Lounge & Pool Bar POS (under R&B Supervisor)',
  },
  {
    staffCode: 'GLM-IN-01',
    name: 'Ibrahim Danjuma',
    userGroup: 'Inventory',
    username: 'inventory',
    station: 'Central Store, Bin Cards & Releases',
  },
];

export const StaffLogin: React.FC<StaffLoginProps> = ({ onSuccess, onBackToPublic }) => {
  const [username, setUsername] = useState('reception');
  const [password, setPassword] = useState('Gladmann2026!');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [mfaChallenge, setMfaChallenge] = useState<{
    challengeToken: string;
    mfaMethod: string;
    staffName: string;
    staffRole: StaffRole;
    verificationCodePreview: string;
  } | null>(null);
  const [mfaCode, setMfaCode] = useState('');

  const selectedAccount = USER_GROUP_ACCOUNTS.find(
    (a) => a.username.toLowerCase() === username.trim().toLowerCase()
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = username.trim();
    if (!cleaned) {
      setError('Please enter your assigned username.');
      return;
    }
    if (cleaned.includes('@')) {
      setError('Email sign-in is disabled. Please sign in with your admin-assigned username and password.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await api.login(cleaned, password);
      if ('mfaRequired' in res && res.mfaRequired) {
        setMfaChallenge({
          challengeToken: res.challengeToken,
          mfaMethod: res.mfaMethod,
          staffName: res.staffName,
          staffRole: res.staffRole,
          verificationCodePreview: res.verificationCodePreview,
        });
        setMfaCode('');
      } else if ('user' in res) {
        onSuccess(res.user);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mfaChallenge) return;
    setLoading(true);
    setError(null);
    try {
      const user = await api.verifyMfa(mfaChallenge.challengeToken, mfaCode);
      onSuccess(user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'MFA verification failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0B192C] flex flex-col justify-center px-4 py-10">
      <div className="max-w-6xl w-full mx-auto grid grid-cols-1 lg:grid-cols-12 bg-white border border-slate-200 rounded-lg overflow-hidden shadow-2xl">
        {/* Left: Staff Sign-In / 2-Step MFA Verification */}
        <div className="lg:col-span-5 p-8 sm:p-10 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-4 mb-8">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-[#C59B43]" />
                <span className="text-xs font-semibold uppercase tracking-wider text-[#A8802B]">
                  Gladmann HMS · Fintech Vault
                </span>
              </div>
              <button
                type="button"
                onClick={onBackToPublic}
                className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-[#0B192C] cursor-pointer"
              >
                Guest Booking
                <ExternalLink className="w-3 h-3" />
              </button>
            </div>

            {mfaChallenge ? (
              <div>
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#A8802B] mb-2">
                  <KeyRound className="w-4 h-4" />
                  Step 2 of 2 · Multi-Factor Verification
                </div>
                <h1
                  style={{ fontFamily: 'var(--font-display)' }}
                  className="text-3xl font-semibold text-[#0B192C] mb-2"
                >
                  Verify Workstation Identity
                </h1>
                <p className="text-sm text-slate-600 mb-5">
                  Privileged account <span className="font-semibold text-[#0B192C]">{mfaChallenge.staffName}</span> ({mfaChallenge.staffRole}) requires a 6-digit MFA code to establish a signed session.
                </p>

                <div className="p-3.5 bg-[#F8F9FA] border border-slate-200 rounded-md mb-5 text-xs space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500 font-medium">Method: {mfaChallenge.mfaMethod}</span>
                    <button
                      type="button"
                      onClick={() => setMfaCode(mfaChallenge.verificationCodePreview)}
                      className="text-[#0B192C] font-semibold underline cursor-pointer"
                    >
                      Autofill Code
                    </button>
                  </div>
                  <p className="font-mono text-sm font-bold text-[#0B192C] tracking-widest">
                    One-Time Code: {mfaChallenge.verificationCodePreview}
                  </p>
                </div>

                <form onSubmit={handleVerifyMfa} className="space-y-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      6-Digit TOTP / Verification Code
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      required
                      value={mfaCode}
                      onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="000000"
                      className="w-full h-12 px-3 border border-slate-300 rounded-md text-lg font-mono tracking-[0.35em] text-center focus:outline-none focus:border-[#0B192C]"
                    />
                  </div>

                  {error && (
                    <p className="text-sm text-rose-700 bg-rose-50 border border-rose-200 rounded-md px-3 py-2">
                      {error}
                    </p>
                  )}

                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setMfaChallenge(null);
                        setError(null);
                      }}
                      className="px-4 h-11 border border-slate-300 rounded-md text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      Back
                    </button>
                    <button
                      type="submit"
                      disabled={loading || mfaCode.length !== 6}
                      className="flex-1 h-11 bg-[#0B192C] hover:bg-[#132844] disabled:opacity-60 text-white text-sm font-semibold rounded-md transition-colors cursor-pointer"
                    >
                      {loading ? 'Verifying MFA Token...' : 'Verify & Open Portal'}
                    </button>
                  </div>
                </form>
              </div>
            ) : (
              <div>
                <h1
                  style={{ fontFamily: 'var(--font-display)' }}
                  className="text-3xl font-semibold text-[#0B192C] mb-2"
                >
                  Hotel Management System
                </h1>
                <p className="text-sm text-slate-600 mb-6">
                  Sign in with the username and password assigned by your administrator. RBAC, MFA,
                  session timeouts, and branch isolation are enforced server-side.
                </p>

                <form onSubmit={handleSubmit} className="space-y-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Username
                    </label>
                    <input
                      type="text"
                      required
                      autoComplete="username"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="e.g. reception"
                      className="w-full h-11 px-3 border border-slate-300 rounded-md text-sm font-mono focus:outline-none focus:border-[#0B192C]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Password
                    </label>
                    <input
                      type="password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full h-11 px-3 border border-slate-300 rounded-md text-sm focus:outline-none focus:border-[#0B192C]"
                    />
                  </div>

                  {selectedAccount && (
                    <div className="p-3 bg-[#F8F9FA] border border-slate-200 rounded-md text-xs">
                      <p className="font-semibold text-[#0B192C]">
                        User Group:{' '}
                        {formatRoleLabel(
                          selectedAccount.userGroup,
                          selectedAccount.supervisorUnit,
                          selectedAccount.department,
                          selectedAccount.salesPoint
                        )}
                      </p>
                      <p className="text-slate-600 mt-0.5">
                        {getUserGroupDescription(selectedAccount.userGroup)}
                      </p>
                    </div>
                  )}

                  {error && (
                    <p className="text-sm text-rose-700 bg-rose-50 border border-rose-200 rounded-md px-3 py-2">
                      {error}
                    </p>
                  )}

                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full h-11 bg-[#0B192C] hover:bg-[#132844] disabled:opacity-60 text-white text-sm font-semibold rounded-md transition-colors cursor-pointer"
                  >
                    {loading ? 'Verifying Credentials...' : 'Sign In to HMS Workstation'}
                  </button>
                </form>
              </div>
            )}
          </div>

          <p className="text-xs text-slate-400 mt-8 font-mono">
            Africa/Lagos (WAT) · NGN (₦) · AES-256-GCM &amp; MFA Enforced
          </p>
        </div>

        {/* Right: User Group Roster Directory */}
        <div className="lg:col-span-7 bg-[#F8F9FA] border-t lg:border-t-0 lg:border-l border-slate-200 p-6 sm:p-8">
          <div className="flex items-center justify-between gap-4 mb-4">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Staff User Groups (Click Row to Autofill Terminal)
            </h2>
            <span className="text-xs font-mono text-slate-500">10 Permission Tiers</span>
          </div>

          <div className="border border-slate-200 rounded-md bg-white overflow-x-auto max-h-[540px] overflow-y-auto">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-left text-slate-500">
                <tr>
                  <th className="py-2.5 px-3 font-semibold">Staff</th>
                  <th className="py-2.5 px-3 font-semibold">User Group</th>
                  <th className="py-2.5 px-3 font-semibold">Assigned Unit / Scope</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Username</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {USER_GROUP_ACCOUNTS.map((acc) => {
                  const selected = username.trim().toLowerCase() === acc.username;
                  return (
                    <tr
                      key={acc.username}
                      onClick={() => {
                        setUsername(acc.username);
                        setPassword('Gladmann2026!');
                        setMfaChallenge(null);
                        setError(null);
                      }}
                      className={`cursor-pointer transition-colors ${
                        selected ? 'bg-[#0B192C]/8' : 'hover:bg-slate-50'
                      }`}
                    >
                      <td className="py-2 px-3">
                        <p className="font-semibold text-[#0B192C]">{acc.name}</p>
                        <p className="font-mono text-[11px] text-slate-400">{acc.staffCode}</p>
                      </td>
                      <td className="py-2 px-3 font-semibold text-[#0B192C] whitespace-nowrap">
                        {formatRoleLabel(
                          acc.userGroup,
                          acc.supervisorUnit,
                          acc.department,
                          acc.salesPoint
                        )}
                      </td>
                      <td className="py-2 px-3 text-slate-600">{acc.station}</td>
                      <td className="py-2 px-3 text-right font-mono text-[11px] text-slate-700 font-semibold">
                        {acc.username}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <p className="text-xs text-slate-500 mt-4 leading-relaxed">
            Sign in using your assigned username and password only (email sign-in is disabled).
            Privileged tiers (Super Admin, MD, GM, Admin, Auditor, Supervisor, Cost Control) complete
            2-step MFA verification. Additional Abuja Maitama branch staff usernames (e.g.{' '}
            <span className="font-mono">frontdesk.abj</span>,{' '}
            <span className="font-mono">reception.abj</span>) also use password{' '}
            <span className="font-mono">Gladmann2026!</span>.
          </p>
        </div>
      </div>
    </div>
  );
};
