import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  LayoutDashboard, Users, ShoppingBag, Ticket, Coins, Crown, Package, Gift,
  Coffee, Megaphone, LineChart, UserCog, ClipboardList, Settings, LogOut, UserCheck, Printer, SlidersHorizontal, BookOpen, Share2, MapPin, Building2, MonitorSmartphone, DatabaseZap, Sparkles, X, ChevronDown, ChevronRight, Truck, Warehouse, ClipboardCheck, RotateCcw, AlertTriangle, ArrowRightLeft, Trash2, Link2
} from 'lucide-react';

import { canAccessAdminPage } from '../lib/adminPermissions';
import { adminRequest } from '../lib/adminApi';

const STOCK_MANAGEMENT_PAGES = new Set([
  'Supply Needs',
  'Stock Value',
  'Purchase Orders',
  'Stock Return',
  'Stock Take',
  'Stock Loss Report',
  'Stock Transfer',
  'Audit Trail',
  'Wastage Record',
]);

const Sidebar = ({ currentPage, setCurrentPage, onLogout, currentTenant, currentUser, mobileOpen, onClose }) => {
  const [showLogoutModal, setShowLogoutModal] = useState(false);
  const [retentionDueCount, setRetentionDueCount] = useState(0);
  const [stockOpen, setStockOpen] = useState(() => STOCK_MANAGEMENT_PAGES.has(currentPage));
  const menuItems = [
    { name: 'Barista Console', icon: Coffee, section: 'Daily work', hideOnMobile: true },
    { name: 'Dashboard', icon: LayoutDashboard, section: 'Daily work' },
    { name: 'Orders', icon: ShoppingBag, section: 'Daily work' },
    { name: 'Customers', icon: Users, section: 'Daily work' },
    { name: 'Menu', icon: Coffee, section: 'Products' },
    { name: 'Mobile Scheduled Prices', label: 'Special Hours', icon: Coffee, section: 'Products' },
    { name: 'Options & Nutrition', icon: SlidersHorizontal, section: 'Products' },
    { name: 'Suppliers', icon: Truck, section: 'Products' },
    { name: 'Stock Recipes', icon: Link2, section: 'Products' },
    { name: 'Supply Needs', icon: Package, section: 'Stock Management' },
    { name: 'Stock Value', icon: Warehouse, section: 'Stock Management' },
    { name: 'Purchase Orders', icon: ShoppingBag, section: 'Stock Management' },
    { name: 'Stock Return', icon: RotateCcw, section: 'Stock Management' },
    { name: 'Stock Take', icon: ClipboardCheck, section: 'Stock Management' },
    { name: 'Stock Loss Report', icon: AlertTriangle, section: 'Stock Management' },
    { name: 'Stock Transfer', icon: ArrowRightLeft, section: 'Stock Management' },
    { name: 'Audit Trail', icon: ClipboardList, section: 'Stock Management' },
    { name: 'Wastage Record', icon: Trash2, section: 'Stock Management' },
    { name: 'Marketing', icon: Megaphone, section: 'Marketing & loyalty' },
    { name: 'Voucher', icon: Ticket, section: 'Marketing & loyalty' },
    { name: 'Gift Cards', icon: Gift, section: 'Marketing & loyalty' },
    { name: 'Referral Program', icon: Share2, section: 'Marketing & loyalty' },
    { name: 'Promotional Add-ons', icon: Sparkles, section: 'Marketing & loyalty' },
    { name: 'C2 Credit Ledger', icon: Coins, section: 'Marketing & loyalty' },
    { name: 'Tier Management', icon: Crown, section: 'Marketing & loyalty' },
    { name: 'Finance', icon: LineChart, section: 'Reports' },
    { name: 'Product Report', icon: Package, section: 'Reports' },
    { name: 'Barista Management', icon: UserCheck, section: 'Staff & store' },
    { name: 'Outlets', icon: MapPin, section: 'Staff & store' },
    { name: 'C2 Store Devices', icon: MonitorSmartphone, section: 'Staff & store' },
    { name: 'Staff Guides', icon: BookOpen, section: 'Staff & store' },
    { name: 'Operations', icon: Printer, section: 'Staff & store' },
    { name: 'Admin Management', icon: UserCog, section: 'Administration' },
    { name: 'Deployment', icon: Building2, section: 'Administration' },
    { name: 'Audit Logs', icon: ClipboardList, section: 'Administration' },
    { name: 'Data Retention', icon: DatabaseZap, section: 'Administration' },
    { name: 'Settings', icon: Settings, section: 'Administration' }
  ];

  const visibleMenuItems = menuItems.filter((item) => canAccessAdminPage(currentUser?.roles, item.name));

  useEffect(() => {
    if (!currentUser?.roles?.includes('super_admin')) return;
    let active = true;
    adminRequest('/v1/admin/data-retention/summary')
      .then((summary) => {
        if (!active) return;
        setRetentionDueCount(
          Number(summary.archive_review?.due_now || 0) +
          Number(summary.customer_retention?.due_now || 0) +
          Number(summary.cleanup_candidates?.temporary?.eligible_now || 0) +
          Number(summary.cleanup_candidates?.old_notifications || 0) +
          Number(summary.orphan_media?.eligible_count || 0)
        );
      })
      .catch(() => {
        // The page itself shows actionable errors; navigation remains usable.
      });
    return () => {
      active = false;
    };
  }, [currentUser?.roles]);

  return (
    <>
      {mobileOpen && (
        <div
          className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs z-40 md:hidden animate-in fade-in duration-200"
          onClick={onClose}
          aria-hidden="true"
        />
      )}
      <aside
        className={`w-64 md:w-56 bg-[#2E5E58] text-white h-full md:h-[calc(100vh-2rem)] fixed top-0 bottom-0 md:top-4 md:bottom-4 left-0 md:left-4 flex flex-col p-4 rounded-none md:rounded-3xl z-50 shadow-2xl md:shadow-xl overflow-y-auto transition-transform duration-300 ease-in-out ${
          mobileOpen ? 'translate-x-0' : '-translate-x-full md:translate-x-0'
        }`}
        style={{ fontFamily: 'Afacad, sans-serif' }}
      >
        <button
          type="button"
          onClick={onClose}
          className="absolute top-4 right-4 md:hidden p-1.5 rounded-xl text-white/70 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
          aria-label="Close menu"
        >
          <X size={20} strokeWidth={2.5} />
        </button>

        <div
          className="flex flex-col items-center mt-6 mb-8 cursor-pointer"
          onClick={() => {
            if (setCurrentPage) setCurrentPage('Dashboard');
            if (onClose) onClose();
          }}
        >
          <img src="/c2_logo.png" alt="C2 Logo" className="w-24 h-24 object-contain drop-shadow-md" />
          <div className="mt-3 px-3 py-1.5 rounded-full bg-white/10 text-center border border-white/15">
            <p className="text-[10px] uppercase tracking-[0.2em] text-white/60">Tenant</p>
            <p className="text-sm font-bold leading-tight">{currentTenant?.display_name || 'C2 Coffee & Candle'}</p>
          </div>
        </div>

        <nav className="flex-1 space-y-1">
          {visibleMenuItems.map((item, index) => {
            const Icon = item.icon;
            const isActive = currentPage ? currentPage === item.name : index === 0;
            const startsSection = index === 0 || visibleMenuItems[index - 1].section !== item.section;
            const isStockSection = item.section === 'Stock Management';
            const sectionHasMobileItems = visibleMenuItems.some(
              (m) => m.section === item.section && !m.hideOnMobile
            );
            return (
              <React.Fragment key={item.name}>
                {startsSection && (
                  isStockSection ? (
                    <button
                      type="button"
                      onClick={() => setStockOpen((prev) => !prev)}
                      className={`w-full flex items-center justify-between px-3 text-[10px] font-bold uppercase tracking-[0.16em] text-white/60 hover:text-white cursor-pointer ${index === 0 ? 'mb-1' : 'mb-1 mt-5'} ${sectionHasMobileItems ? '' : 'hidden md:flex'}`}
                    >
                      <span>{item.section}</span>
                      {stockOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                    </button>
                  ) : (
                    <p className={`px-3 text-[10px] font-bold uppercase tracking-[0.16em] text-white/45 ${index === 0 ? 'mb-1' : 'mb-1 mt-5'} ${sectionHasMobileItems ? '' : 'hidden md:block'}`}>
                      {item.section}
                    </p>
                  )
                )}
                {(!isStockSection || stockOpen || isActive) && (
                <a
                  href="#"
                  onClick={(e) => {
                    e.preventDefault();
                    if (setCurrentPage) {
                      setCurrentPage(item.name);
                    }
                    if (onClose) {
                      onClose();
                    }
                  }}
                  className={`${item.hideOnMobile ? 'hidden md:flex' : 'flex'} items-center space-x-3 px-4 py-2.5 rounded-lg transition-all duration-200 text-sm group ${
                    isActive
                      ? 'bg-[#1F3A34] font-medium shadow-sm translate-x-1'
                      : 'hover:bg-[#1F3A34]/80 text-white/85 hover:text-white hover:translate-x-1'
                  }`}
                >
                <div className={`w-5 h-5 flex items-center justify-center transition-transform duration-200 ${isActive ? 'scale-110 text-emerald-300' : 'group-hover:scale-105'}`}>
                  <Icon size={18} strokeWidth={2.5} className="opacity-90" />
                </div>
                <span>{item.label || item.name}</span>
                {item.name === 'Data Retention' && retentionDueCount > 0 && (
                  <span className="ml-auto rounded-full bg-amber-300 px-2 py-0.5 text-[10px] font-bold text-amber-950" title={`${retentionDueCount} retention item(s) need attention`}>
                    {retentionDueCount > 99 ? '99+' : retentionDueCount}
                  </span>
                )}
              </a>
                )}
              </React.Fragment>
          );
        })}
      </nav>

      <div className="mt-auto pt-6">
        <a
          href="#"
          onClick={(e) => {
            e.preventDefault();
            setShowLogoutModal(true);
          }}
          className="flex items-center justify-center space-x-2 w-full px-4 py-3 rounded-xl bg-[#1F3A34] hover:bg-red-500/10 border border-transparent hover:border-red-500/30 text-white/90 hover:text-red-400 transition-all shadow-sm"
        >
          <LogOut size={18} strokeWidth={2.5} />
          <span className="font-medium">Log Out</span>
        </a>
      </div>
      {showLogoutModal && typeof document !== 'undefined' && createPortal(
        <div className="fixed inset-0 z-9999 flex items-center justify-center bg-slate-900/35 backdrop-blur-md p-4 animate-in fade-in duration-200" style={{ fontFamily: 'Recoleta, serif' }}>
          <div className="bg-white rounded-3xl p-8 shadow-2xl max-w-sm w-full border border-gray-100 flex flex-col items-center text-center">
            <div className="w-14 h-14 rounded-full bg-red-100 text-red-600 flex items-center justify-center mb-5 ring-4 ring-red-50">
              <LogOut size={28} strokeWidth={2.5} />
            </div>
            <h3 className="text-2xl font-medium mb-2 text-gray-900">Log Out</h3>
            <p className="text-gray-500 mb-8 text-sm">
              Are you sure you want to log out of your admin session? You will need to sign in again.
            </p>
            <div className="flex space-x-4 w-full">
              <button
                onClick={() => setShowLogoutModal(false)}
                className="flex-1 py-3 px-4 rounded-xl font-bold text-gray-700 bg-gray-100 hover:bg-gray-200 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  setShowLogoutModal(false);
                  if (onLogout) onLogout();
                }}
                className="flex-1 py-3 px-4 rounded-xl font-bold text-white bg-red-500 hover:bg-red-600 transition-colors shadow-sm shadow-red-200"
              >
                Log Out
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
      </aside>
    </>
  );
};

export default Sidebar;
