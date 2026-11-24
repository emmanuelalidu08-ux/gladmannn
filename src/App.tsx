/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useState } from 'react';
import { api, getStoredToken } from './lib/api';
import type { StaffUser } from './types/hotel';
import { PublicWebsite } from './components/PublicWebsite';
import { StaffLogin } from './components/StaffLogin';
import { ManagementPortal } from './components/ManagementPortal';

type AppMode = 'hms' | 'booking';

export default function App() {
  const [mode, setMode] = useState<AppMode>(() =>
    window.location.pathname.startsWith('/booking') ? 'booking' : 'hms'
  );
  const [staffUser, setStaffUser] = useState<StaffUser | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);

  useEffect(() => {
    const restoreSession = async () => {
      if (!getStoredToken()) {
        try {
          const me = await api.getMe();
          setStaffUser(me.user);
        } catch {
          setStaffUser(null);
        } finally {
          setCheckingAuth(false);
        }
        return;
      }
      try {
        const me = await api.getMe();
        setStaffUser(me.user);
      } catch {
        setStaffUser(null);
      } finally {
        setCheckingAuth(false);
      }
    };
    restoreSession();
  }, []);

  const navigateMode = (next: AppMode) => {
    setMode(next);
    const targetPath = next === 'booking' ? '/booking' : '/';
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, '', targetPath);
    }
  };

  useEffect(() => {
    const onPopState = () => {
      setMode(window.location.pathname.startsWith('/booking') ? 'booking' : 'hms');
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch {
      // Ignore logout errors
    }
    setStaffUser(null);
    navigateMode('hms');
  };

  if (mode === 'booking') {
    return <PublicWebsite onOpenStaffPortal={() => navigateMode('hms')} />;
  }

  if (checkingAuth) {
    return (
      <div className="min-h-screen bg-[#0B192C] flex items-center justify-center text-white text-sm">
        Loading Gladmann Hotel Management System...
      </div>
    );
  }

  if (!staffUser) {
    return (
      <StaffLogin
        onSuccess={(user) => setStaffUser(user)}
        onBackToPublic={() => navigateMode('booking')}
      />
    );
  }

  return (
    <ManagementPortal
      user={staffUser}
      onLogout={handleLogout}
      onViewPublicSite={() => navigateMode('booking')}
    />
  );
}
