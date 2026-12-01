import React, { useCallback, useEffect, useState } from 'react';
import { adminRequest, loadAdminMenu, loadAdminStores } from '../lib/adminApi';
import { showAdminError, showAdminSuccess } from '../lib/adminToast';

const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const empty = { name: '', store_id: '', days: [1, 2, 3, 4, 5], start: '11:00', end: '14:00', start_date: '', end_date: '', is_active: false };
const minutes = (time) => { const [h, m] = time.split(':').map(Number); return h * 60 + m; };
const clock = (value) => `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;

export default function MobilePriceSchedules() {
  const [items, setItems] = useState([]);
  const [stores, setStores] = useState([]);
  const [schedules, setSchedules] = useState([]);
  const [form, setForm] = useState(empty);
  const [selected, setSelected] = useState([]);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const [menu, outletData, result] = await Promise.all([
      loadAdminMenu(), loadAdminStores(), adminRequest('/v1/admin/mobile-price-schedules'),
    ]);
    setItems((menu.categories || []).flatMap((category) => category.items || []).filter((item) => item.is_active));
    setStores(outletData.stores || []);
    setSchedules(result.schedules || []);
  }, []);
  useEffect(() => { load().catch((error) => showAdminError(error.message)); }, [load]);
  const update = (key, value) => setForm((old) => ({ ...old, [key]: value }));
  const reset = () => { setEditing(null); setForm(empty); setSelected([]); setSearch(''); };
  const edit = (schedule) => {
    setEditing(schedule.id);
    setForm({ ...schedule, start: clock(schedule.start_minute), end: clock(schedule.end_minute),
      start_date: schedule.start_date || '', end_date: schedule.end_date || '' });
    setSelected([{ id: Number(schedule.menu_item_id), name: schedule.item_name,
      price_rm: String(schedule.price_rm), price_tokens: String(schedule.price_tokens) }]);
    setSearch('');
  };
  const toggleItem = (item, checked) => setSelected((old) => checked
    ? [...old, { id: Number(item.id), name: item.name, price_rm: '', price_tokens: '' }]
    : old.filter((entry) => entry.id !== Number(item.id)));
  const updatePrice = (id, field, value) => setSelected((old) => old.map((entry) =>
    entry.id === id ? { ...entry, [field]: value } : entry));
  const save = async (event) => {
    event.preventDefault();
    if (!form.days.length) { showAdminError('Select at least one day.'); return; }
    if (!selected.length) { showAdminError('Select at least one item.'); return; }
    if (selected.some((entry) => entry.price_rm === '' || entry.price_tokens === '')) {
      showAdminError('Enter an RM price and token price for every selected item.'); return;
    }
    const values = selected.map((entry) => ({
      name: form.name, store_id: Number(form.store_id), menu_item_id: entry.id,
      days: form.days, start_minute: minutes(form.start), end_minute: minutes(form.end),
      start_date: form.start_date || null, end_date: form.end_date || null,
      price_rm: Number(entry.price_rm), price_tokens: Number(entry.price_tokens), is_active: form.is_active,
    }));
    setBusy(true);
    try {
      await adminRequest(editing ? `/v1/admin/mobile-price-schedules/${editing}` : '/v1/admin/mobile-price-schedules/batch', {
        method: editing ? 'PUT' : 'POST', body: JSON.stringify(editing ? values[0] : { schedules: values }),
      });
      showAdminSuccess(editing ? 'Special hours updated.' : `Special hours saved for ${values.length} item${values.length === 1 ? '' : 's'}.`);
      reset(); await load();
    } catch (error) { showAdminError(error.message || 'Unable to save special hours.'); } finally { setBusy(false); }
  };
  const input = 'w-full rounded-lg border border-gray-300 px-3 py-2';
  const filteredItems = items.filter((item) => item.name.toLowerCase().includes(search.trim().toLowerCase()));
  return <div className="space-y-5 p-4">
    <div><h1 className="text-2xl font-bold">Special Hours</h1><p>Set special mobile prices for selected items at an outlet. Vouchers do not apply to special-priced items.</p></div>
    <form onSubmit={save} className="grid gap-3 rounded-xl border p-4 md:grid-cols-2">
      <label>Name<input className={input} required maxLength={160} value={form.name} onChange={(e) => update('name', e.target.value)} /></label>
      <label>Outlet<select className={input} required disabled={!!editing} value={form.store_id} onChange={(e) => update('store_id', e.target.value)}><option value="">Select outlet</option>{stores.map((store) => <option key={store.id} value={store.id}>{store.name}</option>)}</select></label>
      <fieldset className="md:col-span-2"><legend>Days</legend><div className="flex flex-wrap gap-3">{days.map((day, index) => <label key={day}><input type="checkbox" checked={form.days.includes(index + 1)} onChange={(e) => update('days', e.target.checked ? [...form.days, index + 1] : form.days.filter((d) => d !== index + 1))} /> {day}</label>)}</div></fieldset>
      <label>Start time<input className={input} type="time" required value={form.start} onChange={(e) => update('start', e.target.value)} /></label>
      <label>End time<input className={input} type="time" required value={form.end} onChange={(e) => update('end', e.target.value)} /></label>
      <label>Start date (optional)<input className={input} type="date" value={form.start_date} onChange={(e) => update('start_date', e.target.value)} /></label>
      <label>End date (optional)<input className={input} type="date" value={form.end_date} onChange={(e) => update('end_date', e.target.value)} /></label>
      {!editing && <fieldset className="space-y-2 md:col-span-2"><legend className="font-semibold">Choose items</legend>
        <label className="block text-sm">Search items<input className={input} type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search menu" /></label>
        <div className="grid max-h-48 gap-2 overflow-y-auto rounded-lg border border-gray-200 p-3 sm:grid-cols-2">
          {filteredItems.map((item) => <label key={item.id} className="flex items-center gap-2"><input type="checkbox" checked={selected.some((entry) => entry.id === Number(item.id))} onChange={(e) => toggleItem(item, e.target.checked)} /> {item.name}</label>)}
          {!filteredItems.length && <p className="text-sm text-gray-500">No matching items.</p>}
        </div>
      </fieldset>}
      <div className="space-y-3 md:col-span-2"><h2 className="font-semibold">{editing ? 'Item price' : `Selected items (${selected.length})`}</h2>
        {!selected.length && <p className="text-sm text-gray-500">Select one or more items and enter each special price.</p>}
        {selected.map((entry) => <div key={entry.id} className="grid items-end gap-3 rounded-lg border border-gray-200 p-3 sm:grid-cols-[minmax(0,1fr)_minmax(100px,150px)_minmax(100px,150px)]">
          <span className="font-medium">{entry.name}</span>
          <label className="text-sm">Special RM price for {entry.name}<input className={input} required type="number" min="0" max="1000000" step="0.01" value={entry.price_rm} onChange={(e) => updatePrice(entry.id, 'price_rm', e.target.value)} /></label>
          <label className="text-sm">Special token price for {entry.name}<input className={input} required type="number" min="0" max="1000000" step="1" value={entry.price_tokens} onChange={(e) => updatePrice(entry.id, 'price_tokens', e.target.value)} /></label>
        </div>)}
      </div>
      <label><input type="checkbox" checked={form.is_active} onChange={(e) => update('is_active', e.target.checked)} /> Enable schedule</label>
      <div className="flex gap-3"><button disabled={busy} className="rounded-lg bg-emerald-800 px-4 py-2 text-white">{editing ? 'Save changes' : 'Create special hours'}</button>{editing && <button type="button" onClick={reset}>Cancel</button>}</div>
    </form>
    <p className="text-sm text-gray-600">Each item is saved as its own schedule and can be edited separately.</p>
    <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr><th>Session</th><th>Outlet</th><th>Item</th><th>Days and time</th><th>RM / tokens</th><th>Status</th><th /></tr></thead><tbody>{schedules.map((schedule) => <tr key={schedule.id}><td>{schedule.name}</td><td>{schedule.store_name}</td><td>{schedule.item_name}</td><td>{schedule.days.map((d) => days[d - 1]).join(', ')} {clock(schedule.start_minute)}–{clock(schedule.end_minute)}</td><td>RM {schedule.price_rm} / {schedule.price_tokens}</td><td>{schedule.is_active ? 'Enabled' : 'Disabled'}</td><td><button type="button" onClick={() => edit(schedule)}>Edit</button></td></tr>)}</tbody></table></div>
  </div>;
}
