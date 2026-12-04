import React, { lazy, Suspense, useEffect, useState } from 'react';
import Layout from './components/Layout';
import Login from './components/Login';
import AdminRecoveryEmailDialog from './components/AdminRecoveryEmailDialog';
import {
  clearAdminExplicitLogout,
  clearAdminTokens,
  logoutAdminSession,
  refreshAdminSession,
  saveAdminTokens,
  wasAdminExplicitlyLoggedOut
} from './lib/adminApi';
import { isTerminalAdminSessionFailure } from './lib/adminSessionPolicy';
import { canAccessAdminPage, firstAccessibleAdminPage } from './lib/adminPermissions';
import { UnsavedChangesProvider, useUnsavedChanges } from './utils/UnsavedChangesContext';

const DashboardHome = lazy(() => import('./components/DashboardHome'));
const BaristaConsole = lazy(() => import('./components/BaristaConsole'));
const Customers = lazy(() => import('./components/Customers'));
const Orders = lazy(() => import('./components/Orders'));
const Profile = lazy(() => import('./components/Profile'));
const LoyaltyTokens = lazy(() => import('./components/LoyaltyTokens'));
const Menu = lazy(() => import('./components/Menu'));
const DealsAndVouchers = lazy(() => import('./components/DealsAndVouchers'));
const OptionsNutrition = lazy(() => import('./components/OptionsNutrition'));
const Marketing = lazy(() => import('./components/Marketing'));
const Finance = lazy(() => import('./components/Finance'));
const RevenueReport = lazy(() => import('./components/RevenueReport'));
const AllTransactions = lazy(() => import('./components/AllTransactions'));
const ExpenseBreakdownFull = lazy(() => import('./components/ExpenseBreakdownFull'));
const AdminManagement = lazy(() => import('./components/AdminManagement'));
const BaristaManagement = lazy(() => import('./components/BaristaManagement'));
const TierManagement = lazy(() => import('./components/TierManagement'));
const ReportByProduct = lazy(() => import('./components/ReportByProduct'));
const AuditLogs = lazy(() => import('./components/AuditLogs'));
const Settings = lazy(() => import('./components/Settings'));
const Operations = lazy(() => import('./components/Operations'));
const StaffGuides = lazy(() => import('./components/StaffGuides'));
const Outlets = lazy(() => import('./components/Outlets'));
const CounterDevices = lazy(() => import('./components/CounterDevices'));
const PlatformTenants = lazy(() => import('./components/PlatformTenants'));
const DataRetention = lazy(() => import('./components/DataRetention'));
const Inventory = lazy(() => import('./components/Inventory'));
const StorehubStockPage = lazy(() => import('./components/StorehubStockPage'));

const LAST_ADMIN_PAGE_KEY = 'c2_admin_last_page';

function readLastAdminPage() {
  try {
    const saved = window.localStorage.getItem(LAST_ADMIN_PAGE_KEY) || 'Dashboard';
    return saved === 'Inventory' ? 'Supply Needs' : saved;
  } catch {
    return 'Dashboard';
  }
}

function saveLastAdminPage(page) {
  try {
    window.localStorage.setItem(LAST_ADMIN_PAGE_KEY, page);
  } catch {
    // Page persistence is a convenience and must never block navigation.
  }
}

function clearLastAdminPage() {
  try {
    window.localStorage.removeItem(LAST_ADMIN_PAGE_KEY);
  } catch {
    // Ignore storage failures during logout/session cleanup.
  }
}

class AdminPageErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null, resetKey: props.resetKey };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  static getDerivedStateFromProps(nextProps, prevState) {
    if (nextProps.resetKey !== prevState.resetKey) {
      return { error: null, resetKey: nextProps.resetKey };
    }
    return null;
  }

  componentDidCatch(error) {
    const msg = String(error?.message || '');
    const isChunkError =
      msg.includes('Failed to fetch dynamically imported module') ||
      msg.includes('Importing a module script failed') ||
      msg.includes('ChunkLoadError');
    if (isChunkError) {
      try {
        const key = 'c2_admin_chunk_reload';
        if (!window.sessionStorage.getItem(key)) {
          window.sessionStorage.setItem(key, '1');
          window.location.reload();
        }
      } catch {
        // Ignore storage errors
      }
    }
  }

  render() {
    if (this.state.error) {
      return (
        <div className="mx-auto my-12 max-w-md rounded-2xl border border-red-200 bg-white p-6 text-center shadow-sm">
          <h2 className="text-base font-bold text-gray-900">Unable to load this page</h2>
          <p className="mt-1.5 text-xs text-gray-500">
            A new build may be available or the page encountered an unexpected error.
          </p>
          <div className="mt-4 flex justify-center gap-2">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-xl bg-[#1F3A34] px-4 py-2 text-xs font-bold text-white hover:bg-[#2E5E58] cursor-pointer"
            >
              Reload app
            </button>
            {this.props.onGoDashboard && (
              <button
                type="button"
                onClick={() => {
                  this.setState({ error: null });
                  this.props.onGoDashboard();
                }}
                className="rounded-xl border border-gray-200 bg-white px-4 py-2 text-xs font-bold text-gray-700 hover:bg-gray-50 cursor-pointer"
              >
                Back to Dashboard
              </button>
            )}
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function AppContent({
  layoutCurrentPage,
  currentPage,
  handleLogout,
  currentTenant,
  currentUser,
  handleUpdateUser,
  onVerifyRecoveryEmail,
  prevPage,
}) {
  const { navigateWithPrompt } = useUnsavedChanges();

  return (
    <Layout
      currentPage={layoutCurrentPage}
      setCurrentPage={navigateWithPrompt}
      onLogout={handleLogout}
      currentTenant={currentTenant}
      currentUser={currentUser}
    >
      <AdminPageErrorBoundary
        resetKey={currentPage}
        onGoDashboard={() => navigateWithPrompt('Dashboard')}
      >
      <Suspense fallback={<div className="flex min-h-[320px] items-center justify-center text-sm font-semibold text-[#2E5E58]">Loading page...</div>}>
        {currentPage === 'Barista Console' && <BaristaConsole currentUser={currentUser} />}
        {currentPage === 'Dashboard' && <DashboardHome setCurrentPage={navigateWithPrompt} />}
        {currentPage === 'Customers' && <Customers currentUser={currentUser} />}
        {currentPage === 'Orders' && <Orders initialShowRefunds={false} currentUser={currentUser} />}
        {currentPage === 'Refunds' && (
          <Orders
            initialShowRefunds={true}
            currentUser={currentUser}
            onBackToOrders={() => navigateWithPrompt('Orders')}
          />
        )}
        {currentPage === 'Profile' && <Profile onBack={() => navigateWithPrompt(prevPage || 'Dashboard')} currentUser={currentUser} onUpdateUser={handleUpdateUser} onVerifyRecoveryEmail={onVerifyRecoveryEmail} />}
        {currentPage === 'Voucher' && <DealsAndVouchers initialTab="vouchers" currentUser={currentUser} onBack={() => navigateWithPrompt(prevPage || 'Dashboard')} onNavigate={navigateWithPrompt} />}
        {currentPage === 'Gift Cards' && <DealsAndVouchers initialTab="gift_cards" currentUser={currentUser} onBack={() => navigateWithPrompt(prevPage || 'Dashboard')} onNavigate={navigateWithPrompt} />}
        {currentPage === 'Referral Program' && <DealsAndVouchers initialTab="referral_program" currentUser={currentUser} onBack={() => navigateWithPrompt(prevPage || 'Dashboard')} onNavigate={navigateWithPrompt} />}
        {currentPage === 'Promotional Add-ons' && <DealsAndVouchers initialTab="promotional_addons" currentUser={currentUser} onBack={() => navigateWithPrompt(prevPage || 'Dashboard')} onNavigate={navigateWithPrompt} />}
        {currentPage === 'C2 Credit Ledger' && <LoyaltyTokens onBack={() => navigateWithPrompt(prevPage || 'Dashboard')} onNavigate={navigateWithPrompt} />}
        {currentPage === 'Tier Management' && <TierManagement onBack={() => navigateWithPrompt('C2 Credit Ledger')} />}
        {currentPage === 'Menu' && <Menu onNavigate={navigateWithPrompt} />}
        {currentPage === 'Mobile Scheduled Prices' && <DealsAndVouchers initialTab="special_hours" currentUser={currentUser} onBack={() => navigateWithPrompt(prevPage || 'Dashboard')} onNavigate={navigateWithPrompt} />}
        {currentPage === 'Options & Nutrition' && <OptionsNutrition />}
        {currentPage === 'Suppliers' && <StorehubStockPage section="suppliers" onNavigate={navigateWithPrompt} />}
        {currentPage === 'Stock Recipes' && <Inventory initialTab="recipes" pageTitle="Stock Recipes" pageSubtitle="Link menu items and options to inventory ingredients for automatic deduction." />}
        {currentPage === 'Inventory' && <Inventory />}
        {currentPage === 'Supply Needs' && <StorehubStockPage section="supply_needs" onNavigate={navigateWithPrompt} />}
        {currentPage === 'Stock Value' && <StorehubStockPage section="stock_value" onNavigate={navigateWithPrompt} />}
        {currentPage === 'Purchase Orders' && <StorehubStockPage section="purchase_orders" onNavigate={navigateWithPrompt} />}
        {currentPage === 'Stock Return' && <StorehubStockPage section="stock_return" onNavigate={navigateWithPrompt} />}
        {currentPage === 'Stock Take' && <StorehubStockPage section="stock_take" onNavigate={navigateWithPrompt} />}
        {currentPage === 'Stock Loss Report' && <StorehubStockPage section="stock_loss_report" onNavigate={navigateWithPrompt} />}
        {currentPage === 'Stock Transfer' && <StorehubStockPage section="stock_transfer" onNavigate={navigateWithPrompt} />}
        {currentPage === 'Audit Trail' && <StorehubStockPage section="audit_trail" onNavigate={navigateWithPrompt} />}
        {currentPage === 'Wastage Record' && <StorehubStockPage section="wastage_record" onNavigate={navigateWithPrompt} />}
        {currentPage === 'Marketing' && <Marketing setCurrentPage={navigateWithPrompt} />}
        {currentPage === 'Finance' && <Finance setCurrentPage={navigateWithPrompt} />}
        {currentPage === 'RevenueReport' && <RevenueReport onBack={() => navigateWithPrompt('Finance')} />}
        {currentPage === 'AllTransactions' && <AllTransactions onBack={() => navigateWithPrompt('Finance')} />}
        {currentPage === 'ExpenseBreakdownFull' && <ExpenseBreakdownFull onBack={() => navigateWithPrompt('Finance')} />}
        {currentPage === 'Product Report' && <ReportByProduct onBack={() => navigateWithPrompt('Finance')} />}
        {currentPage === 'Admin Management' && <AdminManagement currentUser={currentUser} />}
        {currentPage === 'Barista Management' && <BaristaManagement />}
        {currentPage === 'Outlets' && <Outlets currentUser={currentUser} />}
        {currentPage === 'C2 Store Devices' && <CounterDevices currentUser={currentUser} />}
        {currentPage === 'Operations' && <Operations />}
        {currentPage === 'Staff Guides' && <StaffGuides />}
        {currentPage === 'Audit Logs' && <AuditLogs onNavigate={navigateWithPrompt} currentUser={currentUser} />}
        {currentPage === 'Settings' && <Settings setCurrentPage={navigateWithPrompt} currentUser={currentUser} />}
        {currentPage === 'Deployment' && <PlatformTenants currentUser={currentUser} />}
        {currentPage === 'Data Retention' && <DataRetention />}
      </Suspense>
      </AdminPageErrorBoundary>
    </Layout>
  );
}

function App() {
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [isBootstrapping, setIsBootstrapping] = useState(true);
  const [sessionRestoreError, setSessionRestoreError] = useState('');
  const [sessionRestoreAttempt, setSessionRestoreAttempt] = useState(0);
  const [currentTenant, setCurrentTenant] = useState(null);
  const [currentUser, setCurrentUser] = useState(null);
  const [currentPage, setCurrentPage] = useState(readLastAdminPage);
  const [prevPage, setPrevPage] = useState('Dashboard');
  const [emailPromptDismissed, setEmailPromptDismissed] = useState(false);
  const [forceEmailPrompt, setForceEmailPrompt] = useState(false);

  const isBaristaOnly = Array.isArray(currentUser?.roles) &&
    currentUser.roles.length === 1 && currentUser.roles[0] === 'barista';
  const needsRecoveryEmail = Boolean(currentUser?.must_set_email) && !isBaristaOnly;
  const emailPromptOpen = forceEmailPrompt || (needsRecoveryEmail && !emailPromptDismissed);

  useEffect(() => {
    const restoreAdminSession = async () => {
      if (wasAdminExplicitlyLoggedOut()) {
        clearAdminTokens();
        setIsBootstrapping(false);
        return;
      }
      try {
        const response = await refreshAdminSession();

        saveAdminTokens({
          accessToken: response.access_token,
          refreshToken: null
        });
        setCurrentTenant(response.user?.tenant_code ? {
          code: response.user.tenant_code,
          name: response.user.tenant_name,
          display_name: response.user.tenant_display_name
        } : null);
        setCurrentUser(response.user || null);
        setIsLoggedIn(true);
        setSessionRestoreError('');
      } catch (error) {
        if (isTerminalAdminSessionFailure(error)) {
          clearAdminTokens();
          setIsLoggedIn(false);
          setCurrentTenant(null);
          setCurrentUser(null);
          setSessionRestoreError('');
        } else {
          setSessionRestoreError('We could not restore your admin session. Check the connection and try again.');
        }
      } finally {
        setIsBootstrapping(false);
      }
    };

    void restoreAdminSession();
  }, [sessionRestoreAttempt]);

  useEffect(() => {
    const handleSessionExpired = () => {
      setIsLoggedIn(false);
      setCurrentTenant(null);
      setCurrentUser(null);
      setCurrentPage('Dashboard');
      setPrevPage('Dashboard');
      clearLastAdminPage();
    };

    window.addEventListener('c2-admin-session-expired', handleSessionExpired);
    return () => {
      window.removeEventListener('c2-admin-session-expired', handleSessionExpired);
    };
  }, []);

  useEffect(() => {
    if (isLoggedIn) {
      saveLastAdminPage(currentPage);
    }
  }, [currentPage, isLoggedIn]);

  const handleNavigate = (newPage) => {
    if (newPage !== 'Profile' && !canAccessAdminPage(currentUser?.roles, newPage)) {
      return;
    }
    if (currentPage !== newPage) {
      if (currentPage !== 'Profile') {
        setPrevPage(currentPage);
      }
      setCurrentPage(newPage);
    }
  };

  useEffect(() => {
    if (isLoggedIn && currentPage !== 'Profile' && !canAccessAdminPage(currentUser?.roles, currentPage)) {
      setCurrentPage(firstAccessibleAdminPage(currentUser?.roles));
    }
  }, [currentPage, currentUser?.roles, isLoggedIn]);

  const handleUpdateUser = (updates) => {
    setCurrentUser(prev => ({ ...prev, ...updates }));
  };

  const layoutCurrentPage = ['Refunds'].includes(currentPage) ? 'Orders'
    : ['RevenueReport', 'AllTransactions', 'ExpenseBreakdownFull'].includes(currentPage) ? 'Finance'
      : ['Mobile Scheduled Prices', 'Promotional Add-ons', 'Gift Cards', 'Referral Program'].includes(currentPage) ? 'Voucher'
        : currentPage;

  const handleLogout = async () => {
    try {
      await logoutAdminSession();
    } catch {
      // Keep the explicit-logout marker so a failed network request cannot
      // silently restore the refresh-cookie session on the next page load.
    }

    clearAdminTokens();
    setIsLoggedIn(false);
    setCurrentTenant(null);
    setCurrentUser(null);
    setCurrentPage('Dashboard');
    setPrevPage('Dashboard');
    clearLastAdminPage();
  };

  const handleLoginSuccess = ({ accessToken, tenant, user }) => {
    clearAdminExplicitLogout();
    saveAdminTokens({ accessToken, refreshToken: null });
    if (tenant) {
      setCurrentTenant(tenant);
    }
    if (user) {
      setCurrentUser(user);
    }
    setEmailPromptDismissed(false);
    setForceEmailPrompt(false);
    setIsLoggedIn(true);
    const savedPage = readLastAdminPage();
    setCurrentPage(canAccessAdminPage(user?.roles, savedPage) ? savedPage : firstAccessibleAdminPage(user?.roles));
  };

  if (isBootstrapping) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F5F3EE] text-[#2E5E58] font-semibold">
        Restoring admin session...
      </div>
    );
  }

  if (sessionRestoreError) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F5F3EE] px-6 text-center">
        <div className="max-w-md rounded-2xl border border-amber-200 bg-white p-8 shadow-sm">
          <h1 className="text-xl font-bold text-[#1F3A34]">Connection needed</h1>
          <p className="mt-3 text-sm text-gray-600">{sessionRestoreError}</p>
          <button
            type="button"
            onClick={() => {
              setIsBootstrapping(true);
              setSessionRestoreError('');
              setSessionRestoreAttempt((attempt) => attempt + 1);
            }}
            className="mt-6 rounded-lg bg-[#1F3A34] px-4 py-2 text-sm font-semibold text-white hover:bg-[#2E5E58]"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  if (!isLoggedIn) {
    return <Login onLoginSuccess={handleLoginSuccess} />;
  }

  return (
    <>
      <UnsavedChangesProvider onNavigate={handleNavigate}>
        <AppContent
          layoutCurrentPage={layoutCurrentPage}
          currentPage={currentPage}
          handleLogout={handleLogout}
          currentTenant={currentTenant}
          currentUser={currentUser}
          handleUpdateUser={handleUpdateUser}
          onVerifyRecoveryEmail={() => setForceEmailPrompt(true)}
          prevPage={prevPage}
        />
      </UnsavedChangesProvider>
      <AdminRecoveryEmailDialog
        open={emailPromptOpen}
        currentUser={currentUser}
        onClose={() => {
          setForceEmailPrompt(false);
          setEmailPromptDismissed(true);
        }}
        onVerified={(user) => {
          setCurrentUser(user);
          setForceEmailPrompt(false);
          setEmailPromptDismissed(false);
        }}
      />
    </>
  );
}

export default App;
