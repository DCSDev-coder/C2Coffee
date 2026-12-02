import React, { useEffect, useState } from 'react';
import { Clock, Ticket } from 'lucide-react';
import Vouchers from './Vouchers';
import MobilePriceSchedules from './MobilePriceSchedules';

const TABS = [
  { id: 'vouchers', label: 'Vouchers', icon: Ticket },
  { id: 'special_hours', label: 'Special Hours', icon: Clock },
];

export default function DealsAndVouchers({
  initialTab = 'vouchers',
  onBack,
  onNavigate,
}) {
  const [activeTab, setActiveTab] = useState(initialTab);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  return (
    <div className="flex h-full flex-col space-y-5 px-4 pb-8 pt-2 sm:px-6 md:px-8">
      <div className="flex flex-col gap-4 border-b border-gray-200 pb-4 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Vouchers &amp; Special Hours</h1>
          <p className="mt-0.5 text-sm text-gray-500">
            Manage deal pricing in one place — public or issued vouchers and scheduled Special Hours mobile prices.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Deal pricing sections"
          className="inline-flex rounded-xl border border-[#D7E4E0] bg-[#F4F8F7] p-1"
        >
          {TABS.map(({ id, label, icon: Icon }) => {
            const selected = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setActiveTab(id)}
                className={`inline-flex cursor-pointer items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition-colors ${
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
        {activeTab === 'vouchers' ? (
          <Vouchers embedded onBack={onBack} onNavigate={onNavigate} />
        ) : (
          <MobilePriceSchedules embedded />
        )}
      </div>
    </div>
  );
}
