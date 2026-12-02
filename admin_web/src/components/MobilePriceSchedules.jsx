import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Clock, Edit3, Info, Plus, Power, Search, X } from 'lucide-react';
import { adminRequest, loadAdminMenu, loadAdminStores } from '../lib/adminApi';
import { showAdminError, showAdminSuccess } from '../lib/adminToast';

const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const empty = {
  name: '',
  store_id: '',
  days: [1, 2, 3, 4, 5],
  start: '11:00',
  end: '14:00',
  start_date: '',
  end_date: '',
  is_active: false,
};
const minutes = (time) => {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
};
const clock = (value) =>
  `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;

export default function MobilePriceSchedules({ embedded = false }) {
  const formRef = useRef(null);
  const [items, setItems] = useState([]);
  const [stores, setStores] = useState([]);
  const [schedules, setSchedules] = useState([]);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState(empty);
  const [selected, setSelected] = useState([]);
  const [search, setSearch] = useState('');
  const [tableSearch, setTableSearch] = useState('');
  const [outletFilter, setOutletFilter] = useState('all');
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(false);
  const [togglingId, setTogglingId] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [menu, outletData, result] = await Promise.all([
        loadAdminMenu(),
        loadAdminStores(),
        adminRequest('/v1/admin/mobile-price-schedules'),
      ]);
      setItems(
        (menu.categories || [])
          .flatMap((category) => category.items || [])
          .filter((item) => item.is_active)
      );
      setStores(outletData.stores || []);
      setSchedules(result.schedules || []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load().catch((error) => showAdminError(error.message));
  }, [load]);

  const update = (key, value) => setForm((old) => ({ ...old, [key]: value }));

  const reset = () => {
    setEditing(null);
    setForm(empty);
    setSelected([]);
    setSearch('');
  };

  const edit = (schedule) => {
    setEditing(schedule.id);
    setForm({
      ...schedule,
      store_id: String(schedule.store_id),
      start: clock(schedule.start_minute),
      end: clock(schedule.end_minute),
      start_date: schedule.start_date || '',
      end_date: schedule.end_date || '',
    });
    setSelected([
      {
        id: Number(schedule.menu_item_id),
        name: schedule.item_name,
        price_rm: String(schedule.price_rm),
        price_tokens: String(schedule.price_tokens),
      },
    ]);
    setSearch('');
    formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const toggleActive = async (schedule) => {
    if (togglingId !== null) return;
    const nextActive = !schedule.is_active;
    setTogglingId(schedule.id);
    try {
      await adminRequest(`/v1/admin/mobile-price-schedules/${schedule.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: schedule.name,
          store_id: Number(schedule.store_id),
          menu_item_id: Number(schedule.menu_item_id),
          days: schedule.days,
          start_minute: Number(schedule.start_minute),
          end_minute: Number(schedule.end_minute),
          start_date: schedule.start_date || null,
          end_date: schedule.end_date || null,
          price_rm: Number(schedule.price_rm),
          price_tokens: Number(schedule.price_tokens),
          is_active: nextActive,
        }),
      });
      showAdminSuccess(
        nextActive ? 'Special hours enabled.' : 'Special hours disabled.'
      );
      await load();
    } catch (error) {
      showAdminError(error.message || 'Unable to update schedule status.');
    } finally {
      setTogglingId(null);
    }
  };

  const toggleItem = (item, checked) =>
    setSelected((old) =>
      checked
        ? [...old, { id: Number(item.id), name: item.name, price_rm: '', price_tokens: '' }]
        : old.filter((entry) => entry.id !== Number(item.id))
    );

  const updatePrice = (id, field, value) =>
    setSelected((old) =>
      old.map((entry) => (entry.id === id ? { ...entry, [field]: value } : entry))
    );

  const save = async (event) => {
    event.preventDefault();
    if (!form.name.trim()) {
      showAdminError('Enter a session name.');
      return;
    }
    if (!form.store_id) {
      showAdminError('Select an outlet.');
      return;
    }
    if (!form.days.length) {
      showAdminError('Select at least one day.');
      return;
    }
    if (minutes(form.start) === minutes(form.end)) {
      showAdminError('Start time and end time must be different.');
      return;
    }
    if (form.start_date && form.end_date && form.start_date > form.end_date) {
      showAdminError('End date must not be earlier than start date.');
      return;
    }
    if (!selected.length) {
      showAdminError('Select at least one item.');
      return;
    }
    if (selected.some((entry) => entry.price_rm === '' || entry.price_tokens === '')) {
      showAdminError('Enter an RM price and token price for every selected item.');
      return;
    }
    if (
      selected.some(
        (entry) =>
          !Number.isInteger(Number(entry.price_tokens)) || Number(entry.price_tokens) < 0
      )
    ) {
      showAdminError('Token price must be a whole number (0 or higher).');
      return;
    }
    const values = selected.map((entry) => ({
      name: form.name.trim(),
      store_id: Number(form.store_id),
      menu_item_id: entry.id,
      days: form.days,
      start_minute: minutes(form.start),
      end_minute: minutes(form.end),
      start_date: form.start_date || null,
      end_date: form.end_date || null,
      price_rm: Number(entry.price_rm),
      price_tokens: Number(entry.price_tokens),
      is_active: form.is_active,
    }));
    setBusy(true);
    try {
      await adminRequest(
        editing
          ? `/v1/admin/mobile-price-schedules/${editing}`
          : '/v1/admin/mobile-price-schedules/batch',
        {
          method: editing ? 'PUT' : 'POST',
          body: JSON.stringify(editing ? values[0] : { schedules: values }),
        }
      );
      showAdminSuccess(
        editing
          ? 'Special hours updated.'
          : `Special hours saved for ${values.length} item${values.length === 1 ? '' : 's'}.`
      );
      reset();
      await load();
    } catch (error) {
      showAdminError(error.message || 'Unable to save special hours.');
    } finally {
      setBusy(false);
    }
  };

  const input =
    'mt-1 w-full rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-[#2E5E58] focus:outline-none focus:ring-2 focus:ring-[#2E5E58]/15 disabled:bg-gray-100';

  const filteredItems = items.filter((item) =>
    item.name.toLowerCase().includes(search.trim().toLowerCase())
  );

  const filteredSchedules = useMemo(() => {
    const query = tableSearch.trim().toLowerCase();
    return schedules.filter((schedule) => {
      if (outletFilter !== 'all' && String(schedule.store_id) !== outletFilter) {
        return false;
      }
      if (!query) return true;
      return (
        String(schedule.name || '').toLowerCase().includes(query) ||
        String(schedule.item_name || '').toLowerCase().includes(query) ||
        String(schedule.store_name || '').toLowerCase().includes(query)
      );
    });
  }, [schedules, tableSearch, outletFilter]);

  return (
    <div className={embedded ? 'space-y-6' : 'space-y-6 px-4 pb-8 pt-2 sm:px-6 md:px-8'}>
      {!embedded && (
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Special Hours</h1>
          <p className="mt-0.5 text-sm text-gray-500">
            Set special mobile prices for selected items at an outlet. Vouchers do not apply to special-priced items.
          </p>
        </div>
      )}

      <div className="flex items-start gap-3 rounded-2xl border border-[#D7E4E0] bg-[#F4F8F7] p-4 text-xs text-gray-700">
        <Info size={16} className="mt-0.5 shrink-0 text-[#2E5E58]" />
        <p className="leading-relaxed">
          Set scheduled mobile deal prices for selected items at an outlet.{' '}
          <span className="font-semibold text-gray-900">
            Vouchers do not apply to special-priced items
          </span>{' '}
          while a Special Hours schedule is active. Each item is saved as its own schedule and can be edited separately.
        </p>
      </div>

      <form
        ref={formRef}
        onSubmit={save}
        className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm"
      >
        <div className="mb-4 flex items-center justify-between border-b border-gray-100 pb-3">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#E8F1EF] text-[#2E5E58]">
              {editing ? <Edit3 size={16} /> : <Plus size={16} />}
            </div>
            <div>
              <h2 className="text-base font-bold text-gray-900">
                {editing ? 'Edit Special Hours Schedule' : 'Create Special Hours Schedule'}
              </h2>
              <p className="text-xs text-gray-500">
                Choose the outlet, active days/time window, and item deal prices.
              </p>
            </div>
          </div>
          {editing && (
            <button
              type="button"
              onClick={reset}
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-semibold text-gray-600 hover:bg-gray-50"
            >
              <X size={14} /> Cancel edit
            </button>
          )}
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <label className="text-xs font-semibold text-gray-700">
            Session Name
            <input
              className={input}
              required
              maxLength={160}
              placeholder="e.g. Afternoon Happy Hour"
              value={form.name}
              onChange={(e) => update('name', e.target.value)}
            />
          </label>
          <label className="text-xs font-semibold text-gray-700">
            Outlet
            <select
              className={input}
              required
              disabled={!!editing}
              value={form.store_id}
              onChange={(e) => update('store_id', e.target.value)}
            >
              <option value="">Select outlet</option>
              {stores.map((store) => (
                <option key={store.id} value={store.id}>
                  {store.name}
                </option>
              ))}
            </select>
          </label>

          <fieldset className="md:col-span-2">
            <legend className="mb-2 text-xs font-semibold text-gray-700">Active Days</legend>
            <div className="flex flex-wrap gap-2">
              {days.map((day, index) => {
                const checked = form.days.includes(index + 1);
                return (
                  <label
                    key={day}
                    className={`inline-flex cursor-pointer select-none items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                      checked
                        ? 'border-[#2E5E58] bg-[#E8F1EF] text-[#1F3A34]'
                        : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50'
                    }`}
                  >
                    <input
                      type="checkbox"
                      className="sr-only"
                      checked={checked}
                      onChange={(e) =>
                        update(
                          'days',
                          e.target.checked
                            ? [...form.days, index + 1].sort((a, b) => a - b)
                            : form.days.filter((d) => d !== index + 1)
                        )
                      }
                    />
                    {day}
                  </label>
                );
              })}
            </div>
          </fieldset>

          <label className="text-xs font-semibold text-gray-700">
            Start time
            <input
              className={input}
              type="time"
              required
              value={form.start}
              onChange={(e) => update('start', e.target.value)}
            />
          </label>
          <label className="text-xs font-semibold text-gray-700">
            End time
            <input
              className={input}
              type="time"
              required
              value={form.end}
              onChange={(e) => update('end', e.target.value)}
            />
          </label>
          <label className="text-xs font-semibold text-gray-700">
            Start date (optional)
            <input
              className={input}
              type="date"
              value={form.start_date}
              onChange={(e) => update('start_date', e.target.value)}
            />
          </label>
          <label className="text-xs font-semibold text-gray-700">
            End date (optional)
            <input
              className={input}
              type="date"
              value={form.end_date}
              onChange={(e) => update('end_date', e.target.value)}
            />
          </label>

          {!editing && (
            <fieldset className="space-y-2 md:col-span-2">
              <legend className="text-xs font-semibold text-gray-700">Choose items</legend>
              <div className="relative">
                <Search
                  size={15}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-400"
                />
                <input
                  className="w-full rounded-xl border border-gray-300 bg-white py-2 pl-9 pr-3 text-sm text-gray-900 focus:border-[#2E5E58] focus:outline-none focus:ring-2 focus:ring-[#2E5E58]/15"
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search menu items..."
                />
              </div>
              <div className="grid max-h-48 gap-2 overflow-y-auto rounded-xl border border-gray-200 bg-gray-50/50 p-3 sm:grid-cols-2 lg:grid-cols-3">
                {filteredItems.map((item) => {
                  const isPicked = selected.some((entry) => entry.id === Number(item.id));
                  return (
                    <label
                      key={item.id}
                      className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-2 text-sm transition-colors ${
                        isPicked
                          ? 'border-[#2E5E58] bg-[#E8F1EF]/70 font-semibold text-[#1F3A34]'
                          : 'border-transparent bg-white text-gray-700 hover:border-gray-200'
                      }`}
                    >
                      <input
                        type="checkbox"
                        className="accent-[#2E5E58]"
                        checked={isPicked}
                        onChange={(e) => toggleItem(item, e.target.checked)}
                      />
                      <span className="truncate">{item.name}</span>
                    </label>
                  );
                })}
                {!filteredItems.length && (
                  <p className="col-span-full py-2 text-center text-sm text-gray-500">
                    No matching items.
                  </p>
                )}
              </div>
            </fieldset>
          )}

          <div className="space-y-2.5 md:col-span-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500">
              {editing ? 'Item Deal Price' : `Selected items (${selected.length})`}
            </h3>
            {!selected.length && (
              <p className="rounded-xl border border-dashed border-gray-200 bg-gray-50/60 px-4 py-3 text-sm text-gray-500">
                Select one or more items above and enter each special RM and token price.
              </p>
            )}
            {selected.map((entry) => (
              <div
                key={entry.id}
                className="grid items-end gap-3 rounded-xl border border-gray-200 bg-gray-50/40 p-3 sm:grid-cols-[minmax(0,1fr)_minmax(120px,160px)_minmax(120px,160px)]"
              >
                <div className="flex items-center justify-between gap-2 self-center">
                  <span className="text-sm font-semibold text-gray-900">{entry.name}</span>
                  {!editing && (
                    <button
                      type="button"
                      onClick={() =>
                        setSelected((old) => old.filter((item) => item.id !== entry.id))
                      }
                      className="cursor-pointer rounded p-1 text-gray-400 hover:bg-gray-200/70 hover:text-gray-700"
                      title="Remove item"
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>
                <label className="text-xs font-semibold text-gray-600">
                  Special RM price
                  <input
                    className={input}
                    required
                    type="number"
                    min="0"
                    max="1000000"
                    step="0.01"
                    placeholder="0.00"
                    value={entry.price_rm}
                    onChange={(e) => updatePrice(entry.id, 'price_rm', e.target.value)}
                  />
                </label>
                <label className="text-xs font-semibold text-gray-600">
                  Special token price
                  <input
                    className={input}
                    required
                    type="number"
                    min="0"
                    max="1000000"
                    step="1"
                    placeholder="0"
                    value={entry.price_tokens}
                    onChange={(e) => updatePrice(entry.id, 'price_tokens', e.target.value)}
                  />
                </label>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-100 pt-4 md:col-span-2">
            <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-semibold text-gray-800">
              <input
                type="checkbox"
                className="h-4 w-4 accent-[#2E5E58]"
                checked={form.is_active}
                onChange={(e) => update('is_active', e.target.checked)}
              />
              Enable schedule immediately
            </label>
            <div className="flex items-center gap-3">
              {editing && (
                <button
                  type="button"
                  onClick={reset}
                  className="cursor-pointer rounded-xl border border-gray-300 px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50"
                >
                  Cancel
                </button>
              )}
              <button
                disabled={busy}
                className="cursor-pointer rounded-xl bg-[#2E5E58] px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-[#1F3A34] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy
                  ? 'Saving...'
                  : editing
                    ? 'Save changes'
                    : 'Create special hours'}
              </button>
            </div>
          </div>
        </div>
      </form>

      <div className="overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm">
        <div className="flex flex-col gap-3 border-b border-gray-100 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2">
            <Clock size={17} className="text-[#2E5E58]" />
            <h2 className="text-base font-bold text-gray-900">
              Configured Schedules ({filteredSchedules.length})
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search
                size={14}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-400"
              />
              <input
                type="search"
                value={tableSearch}
                onChange={(e) => setTableSearch(e.target.value)}
                placeholder="Filter schedules..."
                className="rounded-xl border border-gray-200 bg-gray-50 py-1.5 pl-8 pr-3 text-xs text-gray-800 focus:border-[#2E5E58] focus:bg-white focus:outline-none"
              />
            </div>
            <select
              value={outletFilter}
              onChange={(e) => setOutletFilter(e.target.value)}
              className="rounded-xl border border-gray-200 bg-gray-50 px-3 py-1.5 text-xs font-medium text-gray-700 focus:border-[#2E5E58] focus:bg-white focus:outline-none"
            >
              <option value="all">All outlets</option>
              {stores.map((store) => (
                <option key={store.id} value={String(store.id)}>
                  {store.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-gray-50/80 text-xs font-semibold uppercase tracking-wide text-gray-500">
              <tr>
                <th className="px-5 py-3">Session</th>
                <th className="px-4 py-3">Outlet</th>
                <th className="px-4 py-3">Item</th>
                <th className="px-4 py-3">Days &amp; Time</th>
                <th className="px-4 py-3">Deal Price</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-5 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loading ? (
                <tr>
                  <td colSpan={7} className="px-5 py-10 text-center text-sm text-gray-500">
                    Loading Special Hours schedules...
                  </td>
                </tr>
              ) : filteredSchedules.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-5 py-10 text-center text-sm text-gray-500">
                    {schedules.length === 0
                      ? 'No Special Hours schedules configured yet.'
                      : 'No schedules match your filter.'}
                  </td>
                </tr>
              ) : (
                filteredSchedules.map((schedule) => {
                  const isOvernight = Number(schedule.end_minute) < Number(schedule.start_minute);
                  const isToggling = togglingId === schedule.id;
                  return (
                    <tr key={schedule.id} className="hover:bg-gray-50/70">
                      <td className="px-5 py-3.5 font-semibold text-gray-900">
                        <div>{schedule.name}</div>
                        {(schedule.start_date || schedule.end_date) && (
                          <div className="mt-0.5 text-xs font-normal text-gray-500">
                            {schedule.start_date || 'Start'} → {schedule.end_date || 'No end'}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-gray-700">{schedule.store_name}</td>
                      <td className="px-4 py-3.5 font-medium text-gray-900">{schedule.item_name}</td>
                      <td className="px-4 py-3.5 text-gray-700">
                        <div className="text-xs font-semibold text-gray-800">
                          {schedule.days.map((d) => days[d - 1]).join(', ')}
                        </div>
                        <div className="text-xs text-gray-500">
                          {clock(schedule.start_minute)} – {clock(schedule.end_minute)}
                          {isOvernight ? ' (next day)' : ''}
                        </div>
                      </td>
                      <td className="px-4 py-3.5 font-semibold text-[#1F3A34]">
                        RM {schedule.price_rm} / {schedule.price_tokens} tokens
                      </td>
                      <td className="px-4 py-3.5">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                            schedule.is_active
                              ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200'
                              : 'bg-gray-100 text-gray-600 ring-1 ring-gray-200'
                          }`}
                        >
                          {schedule.is_active ? 'Enabled' : 'Disabled'}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isToggling}
                            onClick={() => toggleActive(schedule)}
                            className={`inline-flex cursor-pointer items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50 ${
                              schedule.is_active
                                ? 'border-amber-200 bg-amber-50/70 text-amber-800 hover:bg-amber-100'
                                : 'border-emerald-200 bg-emerald-50/70 text-emerald-800 hover:bg-emerald-100'
                            }`}
                          >
                            <Power size={12} />
                            {isToggling
                              ? 'Updating...'
                              : schedule.is_active
                                ? 'Disable'
                                : 'Enable'}
                          </button>
                          <button
                            type="button"
                            onClick={() => edit(schedule)}
                            className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-gray-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-gray-700 hover:border-[#2E5E58] hover:text-[#2E5E58]"
                          >
                            <Edit3 size={12} /> Edit
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
