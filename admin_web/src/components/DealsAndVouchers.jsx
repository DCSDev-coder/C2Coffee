import React, { useEffect, useMemo, useState } from 'react';
import { Clock, Gift, Share2, Sparkles, Ticket } from 'lucide-react';
import { canAccessAdminPage } from '../lib/adminPermissions';
import Vouchers from './Vouchers';
import MobilePriceSchedules from './MobilePriceSchedules';
import PromotionalAddons from './PromotionalAddons';
import GiftCards from './GiftCards';
import ReferralProgram from './ReferralProgram';

const ALL_TABS = [
  { id: 'vouchers', label: 'Vouchers', icon: Ticket, permissionPage: 'VouchersTab' },
  { id: 'special_hours', label: 'Special Hours', icon: Clock, permissionPage: 'Mobile Scheduled Prices' },
  { id: 'promotional_addons', label: 'Promotional Add-ons', icon: Sparkles, permissionPage: 'Promotional Add-ons' },
  { id: 'gift_cards', label: 'Gift Cards', icon: Gift, permissionPage: 'Gift Cards' },
  { id: 'referral_program', label: 'Referral Program', icon: Share2, permissionPage: 'Referral Program' },
];

export default function DealsAndVouchers({
  initialTab = 'vouchers',
  currentUser,
  onBack,
  onNavigate,
}) {
  const visibleTabs = useMemo(() => {
    const roles = currentUser?.roles;
    if (!Array.isArray(roles) || roles.length === 0) return ALL_TABS;
    const allowed = ALL_TABS.filter((tab) =>
      canAccessAdminPage(roles, tab.permissionPage),
    );
    return allowed.length > 0 ? allowed : ALL_TABS;
  }, [currentUser?.roles]);

  const [activeTab, setActiveTab] = useState(() =>
    visibleTabs.some((tab) => tab.id === initialTab)
      ? initialTab
      : visibleTabs[0].id,
  );

  useEffect(() => {
    setActiveTab(
      visibleTabs.some((tab) => tab.id === initialTab)
        ? initialTab
        : visibleTabs[0].id,
    );
  }, [initialTab, visibleTabs]);

  return (
    <div className="flex h-full flex-col space-y-5 px-4 pb-8 pt-2 sm:px-6 md:px-8">
      <div className="flex flex-col gap-4 border-b border-gray-200 pb-4 xl:flex-row xl:items-end xl:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Promotions</h1>
          <p className="mt-0.5 text-sm text-gray-500">
            Manage vouchers, Special Hours, promotional add-ons, gift cards, and referral programs in one place.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Promotion sections"
          className="inline-flex flex-wrap gap-1 rounded-xl border border-[#D7E4E0] bg-[#F4F8F7] p-1"
        >
          {visibleTabs.map(({ id, label, icon: Icon }) => {
            const selected = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setActiveTab(id)}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-2 text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap ${
                  selected
                    ? 'bg-[#2E5E58] text-white shadow-sm'
                    : 'text-[#2E5E58] hover:bg-white/70'
                }`}
              >
                <Icon size={15} />
                {label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="min-h-0 flex-1">
        {activeTab === 'vouchers' && (
          <Vouchers embedded onBack={onBack} onNavigate={onNavigate} />
        )}
        {activeTab === 'special_hours' && <MobilePriceSchedules embedded />}
        {activeTab === 'promotional_addons' && <PromotionalAddons embedded />}
        {activeTab === 'gift_cards' && (
          <GiftCards embedded currentUser={currentUser} />
        )}
        {activeTab === 'referral_program' && <ReferralProgram embedded />}
      </div>
    </div>
  );
}
