import { useState, useEffect, useRef } from 'react';
import { can, canOnBooking, isStaffUser } from '../../utils/staffAccess';
import {
  User,
  Phone,
  FileText,
  Edit2,
  Save,
  ChevronLeft,
  ChevronRight,
  Search,
  Calendar,
  Clock,
  Plus,
  X,
  Mail,
  MapPin,
  Users,
  Briefcase,
  ChevronDown,
  CheckCircle,
  TrendingUp,
  Loader2,
  DollarSign,
  Lightbulb,
  LayoutGrid,
  List,
  Trash2,
  CreditCard,
  Palette,
  Target
} from 'lucide-react';

// Standing fees (processing fee, supplies) applied to staff-created bookings.
// MIRRORS utils/catalogFees.js buildFeeLines on the backend, which is the source of
// truth for what actually gets charged — fixed fees first, then percentage fees on the
// service subtotal PLUS those fixed fees, so a percentage is never taken on tax and two
// percentage fees can't compound. Keep the two in step.
function computeFeeLines(catalog, base) {
  const round2 = v => Math.round((parseFloat(v) || 0) * 100) / 100;
  const usable = (catalog || []).filter(c => {
    const amount = parseFloat(c?.amount);
    return c?.name && Number.isFinite(amount) && amount > 0;
  });
  const isPercent = c => c.amount_type === 'percentage' || c.amount_type === 'percent';

  const lines = usable.filter(c => !isPercent(c)).map(c => ({
    name: c.name, amount: round2(c.amount), taxable: !!c.taxable,
  }));
  const percentBase = round2(base + lines.reduce((sum, l) => sum + l.amount, 0));
  for (const c of usable.filter(isPercent)) {
    const amount = round2(percentBase * (parseFloat(c.amount) / 100));
    if (amount > 0) lines.push({ name: c.name, amount, taxable: !!c.taxable });
  }
  return lines;
}

// Display names for payment processors. Clover is absent on purpose — it can't
// create invoices via API, so it never appears as a draft target.
const processorLabels = {
  square: 'Square',
  stripe: 'Stripe',
  paypal: 'PayPal',
  quickbooks: 'QuickBooks',
};

export default function BookingCalendar({ apiUrl, user, services, employees, authFetch, bookingPrefill, onBookingPrefillConsumed }) {
  // Team-member permissions. These only hide buttons; the server refuses the request anyway.
  const canCreate = can(user, 'booking-calendar.create');
  const canEditB = (b) => canOnBooking(user, 'edit', b);
  const canDeleteB = (b) => canOnBooking(user, 'delete', b);
  const formatTime = (time24) => {
    if (!time24) return '';
    const [hours, minutes] = time24.split(':').map(Number);
    const period = hours >= 12 ? 'PM' : 'AM';
    const hours12 = hours % 12 || 12;
    return `${String(hours12).padStart(2, '0')}:${String(minutes).padStart(2, '0')}${period}`;
  };

  const showToast = (message, type = 'success') => {
    setToast({ show: true, message, type });
    setTimeout(() => {
      setToast({ show: false, message: '', type: 'success' });
    }, 3000);
  };

  const [selectedBooking, setSelectedBooking] = useState(null);
  const [showBookingModal, setShowBookingModal] = useState(false);
  const [bookingNotes, setBookingNotes] = useState('');
  const [editingNotes, setEditingNotes] = useState(false);
  const [editingBudget, setEditingBudget] = useState(false);
  const [budgetHours, setBudgetHours] = useState('');
  const [savingBudget, setSavingBudget] = useState(false);
  const [bookingUpsells, setBookingUpsells] = useState(null);
  const [upsellLoading, setUpsellLoading] = useState(false);
  const [upsellForId, setUpsellForId] = useState(null);
  const [showCustomerPicker, setShowCustomerPicker] = useState(false);
  const [customerPickerTab, setCustomerPickerTab] = useState('customers');
  const [customerPickerSearch, setCustomerPickerSearch] = useState('');
  const [existingCustomers, setExistingCustomers] = useState([]);
  const [existingLeads, setExistingLeads] = useState([]);
  const [loadingPicker, setLoadingPicker] = useState(false);
  const [calendarView, setCalendarView] = useState(() => {
    if (window.innerWidth < 768) return 'day';
    return localStorage.getItem('calendarDefaultView') || 'week';
  });
  const [currentDate, setCurrentDate] = useState(new Date());
  const [allBookings, setAllBookings] = useState([]);
  const [calTimeOff, setCalTimeOff] = useState([]);
  const [filteredBookings, setFilteredBookings] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [showDatePicker, setShowDatePicker] = useState(false);
  const datePickerRef = useRef(null);
  const mobileTodayRef = useRef(null);
  const [toast, setToast] = useState({ show: false, message: '', type: 'success' });
  const [showCreateBookingModal, setShowCreateBookingModal] = useState(false);
  const [isEditingBooking, setIsEditingBooking] = useState(false);
  const [editingBookingId, setEditingBookingId] = useState(null);
  const [sendUpdateEmail, setSendUpdateEmail] = useState(false);
  const [serviceTab, setServiceTab] = useState('main');
  // mainServices / additionalServices are the unified per-line model: each entry is
  // { id, name, price, priceTouched, description }. name starts as the catalog name and
  // can be renamed for this booking. price is a string (user-typed) that
  // auto-fills from the service's catalog price unless the user edits it
  // (priceTouched=true); description auto-fills from the service's default preset and
  // is what lands on the invoice line. Service catalog rows are never affected by
  // per-booking edits.
  const [newBooking, setNewBooking] = useState({
    customerId: '',
    customerName: '',
    customerEmail: '',
    customerPhone: '',
    customerAddress: '',
    mainServices: [],
    additionalServices: [],
    employeeId: '',
    groupId: '',
    bookingDate: '',
    startTime: '',
    notes: '',
    referralSource: '',
  });
  const [creatingBooking, setCreatingBooking] = useState(false);
  // Repeat schedule for a NEW booking. frequency 'none' = a normal one-off booking.
  const [repeat, setRepeat] = useState({ frequency: 'none', endDate: '' });
  // Catalog plans (Services → Recurring Plans). `repeat.frequency` holds the dropdown choice:
  // 'none' | 'plan:<id>' (billed membership) | a bare frequency (schedule only, no billing).
  const [servicePlans, setServicePlans] = useState([]);
  useEffect(() => {
    let cancelled = false;
    authFetch(`${apiUrl}/api/service-plans`)
      .then(r => r.json())
      .then(d => { if (!cancelled) setServicePlans(d.plans || []); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [apiUrl]);
  const repeatPlan = servicePlans.find(p => repeat.frequency === `plan:${p.id}`) || null;
  const [bookingFormSnapshot, setBookingFormSnapshot] = useState(null);
  // Reusable line-item descriptions, keyed off the service. Loaded once; the picker
  // under each service line offers these and the default one pre-fills the box.
  const [descriptionPresets, setDescriptionPresets] = useState([]);
  // Which processors this user can push a draft invoice into (and whether Clover is
  // the only thing they've connected, which we have to explain rather than hide).
  const [draftTargets, setDraftTargets] = useState({ connected: [], capable: [], cloverOnly: false });
  const [draftingInvoiceFor, setDraftingInvoiceFor] = useState(null);
  // Result of the last draft, surfaced as a banner with a link. A toast can't carry a
  // clickable link and window.open after an await gets popup-blocked.
  const [draftResult, setDraftResult] = useState(null);
  // Standing fees this business charges. The booking form has to show them or staff
  // quote a total lower than the one that gets saved.
  const [feeCatalog, setFeeCatalog] = useState([]);

  const isBookingDirty = () => bookingFormSnapshot && JSON.stringify(newBooking) !== bookingFormSnapshot;

  // Presets for one service = its own, plus the global (service_id null) ones.
  const presetsForService = (serviceId) => descriptionPresets.filter(
    p => p.service_id === null || Number(p.service_id) === Number(serviceId)
  );

  const defaultDescriptionFor = (serviceId) =>
    descriptionPresets.find(p => p.is_default && Number(p.service_id) === Number(serviceId))?.body || '';

  // Build a service line for the form from a catalog row (or a booking_items row on edit).
  // priceTouched flags "user overrode the price" so the Reset chip can show.
  //
  // descriptionTouched is the equivalent for the description, and it matters: presets
  // load asynchronously, so a brand-new line built before they arrive gets ''. Marking
  // it untouched lets the submit step omit the field entirely, and the backend fills in
  // the service's default preset. Without that flag, an early-opened form would save a
  // blank description over a perfectly good default.
  const buildServiceLine = (serviceId, priceOverride, description, name) => {
    const svc = services.find(s => s.id == serviceId);
    const listed = svc ? parseFloat(svc.price) : 0;
    const hasOverride = priceOverride !== undefined && priceOverride !== null && priceOverride !== '';
    const overridePrice = hasOverride ? parseFloat(priceOverride) : NaN;
    const isCustom = hasOverride && Number.isFinite(overridePrice) && Math.abs(overridePrice - listed) > 0.001;
    const price = (hasOverride && Number.isFinite(overridePrice) ? overridePrice : listed).toFixed(2);
    // On edit the stored value is authoritative — pass it through verbatim (including
    // '') and mark it touched so a deliberately cleared description stays cleared.
    const isStored = description !== undefined && description !== null;
    return {
      id: Number(serviceId),
      name: name || svc?.name || '',
      price,
      priceTouched: isCustom,
      description: isStored ? String(description) : defaultDescriptionFor(serviceId),
      descriptionTouched: isStored,
    };
  };

  // Create a DRAFT invoice inside the merchant's payment processor. The invoice is
  // NOT sent — it lands in Square/Stripe/PayPal/QuickBooks for a human to review and
  // send from there. Opens the processor's page for the draft on success.
  const createDraftInvoice = async (booking, processor) => {
    if (!booking?.id) return;
    setDraftResult(null);
    setDraftingInvoiceFor(booking.id);
    try {
      const response = await authFetch(`${apiUrl}/api/invoices/draft-from-booking/${booking.id}`, {
        method: 'POST',
        body: JSON.stringify(processor ? { processor } : {}),
      });
      const data = await response.json();
      if (!response.ok || !data.success) {
        showToast(data.error || 'Failed to create draft invoice', 'error');
        return;
      }
      const label = processorLabels[data.processor] || data.processor;
      // Deliberately NOT window.open() — this runs after two awaits, so it's outside
      // the user-gesture window and every browser blocks it. Surface a link instead.
      setDraftResult({
        invoiceNumber: data.invoiceNumber,
        label,
        reviewUrl: data.reviewUrl || null,
        alreadyExisted: !!data.alreadyExisted,
      });
      showToast(
        data.alreadyExisted
          ? `Invoice ${data.invoiceNumber} was already drafted in ${label}.`
          : `Draft invoice ${data.invoiceNumber} created in ${label}. The customer was not emailed.`
      );
      fetchAllBookings();
    } catch (error) {
      console.error('Error creating draft invoice:', error);
      showToast('Failed to create draft invoice', 'error');
    } finally {
      setDraftingInvoiceFor(null);
    }
  };

  // Client-side mirror of backend utils/customerContact.js. Returns an error string,
  // or null when the contact block is good.
  const validateBookingContact = ({ customerEmail, customerPhone }) => {
    const email = (customerEmail || '').trim();
    const phone = (customerPhone || '').trim();
    if (!email) return 'Customer email is required to complete a booking';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return 'Enter a valid customer email address';
    if (!phone) return 'Customer phone number is required to complete a booking';
    const digits = (phone.match(/\d/g) || []).length;
    if (digits < 10 || digits > 15) return 'Enter a valid customer phone number';
    return null;
  };

  // Parse a per-line price field into the wire shape. Empty / NaN / negative omits the
  // override so the backend falls back to the catalog price.
  const linePriceForApi = (line) => {
    if (!line.priceTouched) return undefined;
    const parsed = parseFloat(line.price);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
  };


  const closeBookingModal = (force = false) => {
    if (!force && isBookingDirty()) {
      if (!confirm('You have unsaved changes. Are you sure you want to close? Your changes will be lost.')) return;
    }
    setShowCreateBookingModal(false);
    setIsEditingBooking(false);
    setEditingBookingId(null);
    setServiceTab('main');
    setShowCustomerPicker(false);
    setCustomerPickerSearch('');
    setNewBooking({
      customerId: '', customerName: '', customerEmail: '', customerPhone: '',
      customerAddress: '', mainServices: [], additionalServices: [],
      employeeId: '', groupId: '', bookingDate: '', startTime: '', notes: '',
      referralSource: '',
    });
    setBookingFormSnapshot(null);
    setRepeat({ frequency: 'none', endDate: '' });
  };
  const [groups, setGroups] = useState([]);

  useEffect(() => {
    fetchAllBookings();
    fetchGroups();
    fetchDescriptionPresets();
    fetchDraftTargets();
    fetchFeeCatalog();
  }, []);

  // The draft banner belongs to one booking — drop it when a different one is opened,
  // or it reads as if the new booking was just drafted.
  useEffect(() => { setDraftResult(null); }, [selectedBooking?.id]);

  const fetchDescriptionPresets = async () => {
    try {
      const response = await authFetch(`${apiUrl}/api/service-descriptions`);
      const data = await response.json();
      if (Array.isArray(data.presets)) setDescriptionPresets(data.presets);
    } catch (error) {
      // Non-fatal: the description box still works as free text without presets.
      console.error('Error fetching description presets:', error);
    }
  };

  const fetchFeeCatalog = async () => {
    try {
      const response = await authFetch(`${apiUrl}/api/invoices/catalog`);
      const data = await response.json();
      setFeeCatalog(Array.isArray(data?.items) ? data.items : []);
    } catch (error) {
      console.error('Error fetching fee catalog:', error);
    }
  };

  const fetchDraftTargets = async () => {
    try {
      const response = await authFetch(`${apiUrl}/api/invoices/draft-targets`);
      const data = await response.json();
      if (data && Array.isArray(data.capable)) setDraftTargets(data);
    } catch (error) {
      console.error('Error fetching draft invoice targets:', error);
    }
  };

  const fetchGroups = async () => {
    try {
      const response = await authFetch(`${apiUrl}/api/groups`);
      const data = await response.json();
      if (data.groups) {
        setGroups(data.groups);
      }
    } catch (error) {
      console.error('Error fetching groups:', error);
    }
  };

  useEffect(() => {
    const scrollToBusinessHours = async () => {
      try {
        const response = await authFetch(`${apiUrl}/api/business-hours`);
        const data = await response.json();
        const today = new Date().getDay();
        const todayHours = data.hours?.find(h => h.day_of_week === today);
        let startHour = 9;
        if (todayHours && todayHours.is_open && todayHours.open_time) {
          startHour = parseInt(todayHours.open_time.split(':')[0]);
        }
        const timeSlotContainer = document.querySelector('.time-slots-container');
        if (timeSlotContainer) {
          timeSlotContainer.scrollTop = startHour * 81;
        }
      } catch (error) {
        console.error('Error fetching business hours for scroll:', error);
        const timeSlotContainer = document.querySelector('.time-slots-container');
        if (timeSlotContainer) {
          timeSlotContainer.scrollTop = 9 * 81;
        }
      }
    };
    setTimeout(scrollToBusinessHours, 100);
  }, []);

  useEffect(() => {
    if (calendarView === 'week' && window.innerWidth < 768) {
      setTimeout(() => {
        mobileTodayRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 150);
    }
  }, [calendarView, currentDate]);

  useEffect(() => {
    function handleClickOutside(event) {
      if (datePickerRef.current && !datePickerRef.current.contains(event.target)) {
        setShowDatePicker(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const fetchAllBookings = async () => {
    try {
      const response = await authFetch(`${apiUrl}/api/bookings`);
      const data = await response.json();
      if (data.bookings) {
        const sorted = data.bookings.sort((a, b) => 
          new Date(b.booking_date) - new Date(a.booking_date)
        );
        setAllBookings(sorted);
        setFilteredBookings(sorted);
      }
    } catch (error) {
      console.error('Error fetching bookings:', error);
    }
  };

  // Time off (only entries flagged to show on the schedule).
  useEffect(() => {
    (async () => {
      try {
        const r = await authFetch(`${apiUrl}/api/employees/time-off`);
        if (r.ok) { const d = await r.json(); setCalTimeOff((d.timeOff || []).filter(t => t.show_on_schedule !== false)); }
      } catch (e) { /* noop */ }
    })();
  }, []);

  const handleCompleteBooking = async (bookingId) => {
    const target = allBookings.find(b => b.id === bookingId);
    if (target && !canEditB(target)) { showToast('You can only change bookings you created.', 'error'); return; }
    if (!confirm('Mark this booking as completed? This will trigger automated review requests.')) return;
    try {
      const response = await authFetch(`${apiUrl}/api/bookings/${bookingId}/complete`, {
        method: 'PUT'
      });
      const data = await response.json();
      if (data.success) {
        showToast('✅ Booking completed! Automated review sequence started.');
        fetchAllBookings();
      } else {
        showToast('Failed to mark as completed: ' + (data.error || 'Unknown error'), 'error');
      }
    } catch (error) {
      console.error('Error completing booking:', error);
      showToast('Failed to mark as completed', 'error');
    }
  };

  const openCustomerPicker = async () => {
    setShowCustomerPicker(true);
    if (existingCustomers.length > 0 || existingLeads.length > 0) return;
    setLoadingPicker(true);
    try {
      const [custRes, leadRes] = await Promise.all([
        authFetch(`${apiUrl}/api/customers`),
        authFetch(`${apiUrl}/api/leads`),
      ]);
      const custData = await custRes.json();
      const leadData = await leadRes.json();
      setExistingCustomers(custData.customers || []);
      setExistingLeads(leadData.leads || []);
    } catch (err) {
      console.error('Failed to load customers/leads:', err.message);
    } finally {
      setLoadingPicker(false);
    }
  };

  // Arriving from a "Book" button on a lead or customer card: open the create form
  // with their details already filled, so the owner only has to pick a service and a
  // time. Consumed immediately so returning to the calendar later doesn't reopen it.
  useEffect(() => {
    if (!bookingPrefill) return;
    const prefilled = {
      customerId: '', customerName: bookingPrefill.name || '',
      customerEmail: bookingPrefill.email || '', customerPhone: bookingPrefill.phone || '',
      customerAddress: bookingPrefill.address || '',
      mainServices: [], additionalServices: [],
      employeeId: '', groupId: '', bookingDate: '', startTime: '', notes: '',
      referralSource: '',
    };
    setIsEditingBooking(false);
    setEditingBookingId(null);
    setNewBooking(prefilled);
    // Snapshot the prefilled state, not an empty one — otherwise the form counts as
    // dirty the moment it opens and closing it prompts about unsaved changes.
    setBookingFormSnapshot(JSON.stringify(prefilled));
    setShowCreateBookingModal(true);
    onBookingPrefillConsumed?.();
  }, [bookingPrefill, onBookingPrefillConsumed]);

  const selectFromPicker = (person) => {
    setNewBooking(prev => ({
      ...prev,
      customerName: person.name || '',
      customerEmail: person.email || '',
      customerPhone: person.phone || '',
      customerAddress: person.address || prev.customerAddress,
    }));
    setShowCustomerPicker(false);
    setCustomerPickerSearch('');
  };

  const fetchBookingUpsells = async (booking) => {
    const serviceName = booking.items?.[0]?.service_name || '';
    const servicePrice = booking.items?.[0]?.price || booking.total_amount;
    if (!serviceName) return;
    setUpsellLoading(true);
    setBookingUpsells(null);
    setUpsellForId(booking.id);
    try {
      const res = await authFetch(`${apiUrl}/api/market-research/upsells/booking`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serviceName, servicePrice }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed');
      setBookingUpsells(data.upsells || []);
    } catch (err) {
      console.error('Upsell fetch error:', err.message);
    } finally {
      setUpsellLoading(false);
    }
  };

  const handleSaveNotes = async () => {
    if (!selectedBooking) return;
    try {
      const response = await authFetch(`${apiUrl}/api/bookings/${selectedBooking.id}/notes`, {
        method: 'PUT',
        body: JSON.stringify({ notes: bookingNotes })
      });
      const data = await response.json();
      if (response.ok && data.success) {
        setSelectedBooking({ ...selectedBooking, job_notes: bookingNotes });
        setAllBookings(allBookings.map(b => 
          b.id === selectedBooking.id ? { ...b, job_notes: bookingNotes } : b
        ));
        setFilteredBookings(filteredBookings.map(b => 
          b.id === selectedBooking.id ? { ...b, job_notes: bookingNotes } : b
        ));
        setEditingNotes(false);
        showToast('Notes saved successfully!');
      } else {
        showToast('Failed to save notes: ' + (data.error || 'Unknown error'), 'error');
      }
    } catch (error) {
      console.error('Error saving notes:', error);
      showToast('Failed to save notes: ' + error.message, 'error');
    }
  };

  // Default budgeted hours = sum of the service durations on the booking. The manager's
  // override (budgeted_hours) wins when set; otherwise this default is what's used.
  const defaultHoursFor = (booking) =>
    (booking?.items || []).reduce((sum, it) => sum + (parseFloat(it.duration) || 0), 0);

  const effectiveHoursFor = (booking) =>
    booking?.budgeted_hours != null ? parseFloat(booking.budgeted_hours) : defaultHoursFor(booking);

  const handleSaveBudget = async () => {
    if (!selectedBooking) return;
    setSavingBudget(true);
    try {
      const response = await authFetch(`${apiUrl}/api/bookings/${selectedBooking.id}/budgeted-hours`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hours: budgetHours.trim() === '' ? null : budgetHours }),
      });
      const data = await response.json();
      if (response.ok && data.success) {
        const newVal = data.budgeted_hours != null ? parseFloat(data.budgeted_hours) : null;
        setSelectedBooking({ ...selectedBooking, budgeted_hours: newVal });
        setAllBookings(allBookings.map(b => b.id === selectedBooking.id ? { ...b, budgeted_hours: newVal } : b));
        setFilteredBookings(filteredBookings.map(b => b.id === selectedBooking.id ? { ...b, budgeted_hours: newVal } : b));
        setEditingBudget(false);
        showToast(newVal == null ? 'Budgeted hours reset to default' : 'Budgeted hours saved!');
      } else {
        showToast(data.error || 'Failed to save budgeted hours', 'error');
      }
    } catch (error) {
      console.error('Error saving budgeted hours:', error);
      showToast('Failed to save budgeted hours: ' + error.message, 'error');
    } finally {
      setSavingBudget(false);
    }
  };

  const deleteBooking = async (bookingId) => {
    const target = allBookings.find(b => b.id === bookingId);
    if (target && !canDeleteB(target)) { showToast('You can only delete bookings you created.', 'error'); return; }
    if (!confirm('Delete this booking? The owner can restore it from the recycle bin if this was a mistake.')) return;
    try {
      const response = await authFetch(`${apiUrl}/api/bookings/${bookingId}`, { method: 'DELETE' });
      if (response.ok) {
        showToast('Booking deleted', 'success');
        setShowBookingModal(false);
        setSelectedBooking(null);
        fetchAllBookings();
      } else {
        const data = await response.json();
        showToast(data.error || 'Failed to delete booking', 'error');
      }
    } catch (error) {
      console.error('Error deleting booking:', error);
      showToast('Failed to delete booking', 'error');
    }
  };

  const sendCardOnFileLink = async (bookingId) => {
    try {
      const response = await authFetch(`${apiUrl}/api/bookings/${bookingId}/send-card-link`, { method: 'POST' });
      if (response.ok) {
        showToast('Card on file link sent to customer', 'success');
      } else {
        const data = await response.json();
        showToast(data.error || 'Failed to send card link', 'error');
      }
    } catch (error) {
      console.error('Error sending card link:', error);
      showToast('Failed to send card link', 'error');
    }
  };

  const handleCreateBooking = async () => {
    if (!newBooking.customerName || (!repeatPlan && newBooking.mainServices.length === 0)
        || !newBooking.bookingDate || !newBooking.startTime) {
      showToast('Please fill in all required fields', 'error');
      return;
    }
    // Email and phone gate the booking — a customer without either can't be sent a
    // confirmation or an invoice. Mirrors the backend check so the user gets the
    // message inline rather than as a server error.
    const contactError = validateBookingContact(newBooking);
    if (contactError) {
      showToast(contactError, 'error');
      return;
    }
    setCreatingBooking(true);
    // Per-line price override plus the typed description on each main + add-on. The
    // backend re-applies the catalog price when a line omits its price, so untouched
    // lines round-trip safely.
    //
    // `description` is OMITTED entirely when untouched, which is what lets the backend
    // apply the service's default preset. Sending '' would mean "deliberately cleared".
    // That distinction matters because presets load asynchronously: a form opened
    // before they arrive would otherwise save a blank over a good default.
    const toWire = (line) => {
      const wire = { id: line.id, price: linePriceForApi(line) };
      // A cleared name falls back to the catalog name.
      wire.name = line.name.trim() || services.find(s => s.id == line.id)?.name;
      if (line.descriptionTouched) wire.description = line.description || '';
      return wire;
    };
    const mainServices = newBooking.mainServices.map(toWire);
    const additionalServices = newBooking.additionalServices.map(toWire);
    try {
      const customerInfo = {
        name: newBooking.customerName,
        email: newBooking.customerEmail,
        phone: newBooking.customerPhone,
        address: newBooking.customerAddress,
      };
      if (isEditingBooking && editingBookingId) {
        const response = await authFetch(`${apiUrl}/api/bookings/${editingBookingId}`, {
          method: 'PUT',
          body: JSON.stringify({
            mainServices,
            additionalServices,
            bookingDate: newBooking.bookingDate,
            startTime: newBooking.startTime,
            employeeId: newBooking.employeeId || null,
            groupId: newBooking.groupId || null,
            customerInfo,
            notes: newBooking.notes,
            sendEmail: sendUpdateEmail,
          })
        });
        const data = await response.json();
        if (data.success) {
          showToast('Booking updated successfully!');
          closeBookingModal(true);
          fetchAllBookings();
        } else {
          showToast(data.error || 'Failed to update booking', 'error');
        }
      } else if (repeat.frequency !== 'none') {
        const response = await authFetch(`${apiUrl}/api/recurring/create`, {
          method: 'POST',
          body: JSON.stringify({
            ...(repeatPlan
              ? { servicePlanId: repeatPlan.id }
              : { frequency: repeat.frequency, mainServices, additionalServices }),
            startDate: newBooking.bookingDate,
            endDate: repeat.endDate || null,
            startTime: newBooking.startTime,
            employeeId: newBooking.employeeId || null,
            groupId: newBooking.groupId || null,
            customerInfo,
            notes: newBooking.notes,
          })
        });
        const data = await response.json();
        if (data.success) {
          showToast(`Recurring booking set up — ${data.bookingsCreated} visit${data.bookingsCreated === 1 ? '' : 's'} added to the schedule.${data.billed ? (data.cardLinkSent ? (data.usesSavedCard ? ' They already have a card on file, so they were emailed a confirm link (no card entry).' : ' Card link emailed to the customer.') : ` Card link NOT sent: ${data.cardLinkError || 'unknown error'}`) : ''}${data.located ? '' : ' Address not found, so it won\'t show on the map.'}`);
          closeBookingModal(true);
          fetchAllBookings();
        } else {
          showToast(data.error || 'Failed to create recurring booking', 'error');
        }
      } else {
        const response = await authFetch(`${apiUrl}/api/bookings/create`, {
          method: 'POST',
          body: JSON.stringify({
            mainServices,
            additionalServices,
            bookingDate: newBooking.bookingDate,
            startTime: newBooking.startTime,
            employeeId: newBooking.employeeId || null,
            groupId: newBooking.groupId || null,
            customerInfo,
            jobNotes: newBooking.notes,
            referralSource: newBooking.referralSource?.trim() || null,
          })
        });
        const data = await response.json();
        if (data.success) {
          showToast('Booking created successfully!');
          closeBookingModal(true);
          fetchAllBookings();
        } else {
          showToast(data.error || 'Failed to create booking', 'error');
        }
      }
    } catch (error) {
      console.error('Error saving booking:', error);
      showToast('Failed to save booking', 'error');
    } finally {
      setCreatingBooking(false);
    }
  };

  // Get the week range based on currentDate
  const getWeekRange = () => {
    const d = new Date(currentDate);
    const dayOfWeek = d.getDay();
    const start = new Date(d.getFullYear(), d.getMonth(), d.getDate() - dayOfWeek);
    const end = new Date(start);
    end.setDate(end.getDate() + 6);
    return { start, end };
  };

  // Filter bookings to current week + search query
  const getWeekBookings = () => {
    const { start, end } = getWeekRange();
    const startStr = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-${String(start.getDate()).padStart(2, '0')}`;
    const endStr = `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, '0')}-${String(end.getDate()).padStart(2, '0')}`;

    let filtered = allBookings.filter(booking => {
      const bookingDate = booking.booking_date.split('T')[0];
      return bookingDate >= startStr && bookingDate <= endStr;
    });

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      filtered = filtered.filter(booking =>
        booking.customer_name?.toLowerCase().includes(q) ||
        booking.customer_email?.toLowerCase().includes(q) ||
        booking.customer_phone?.includes(q) ||
        booking.service_name?.toLowerCase().includes(q)
      );
    }

    // Sort: active first, then completed at bottom
    return filtered.sort((a, b) => {
      const aCompleted = a.status === 'completed' || a.status === 'cancelled';
      const bCompleted = b.status === 'completed' || b.status === 'cancelled';
      if (aCompleted && !bCompleted) return 1;
      if (!aCompleted && bCompleted) return -1;
      return new Date(a.booking_date + 'T' + (a.start_time || '00:00')) - new Date(b.booking_date + 'T' + (b.start_time || '00:00'));
    });
  };

  // Get the month range based on currentDate
  const getMonthRange = () => {
    const year = currentDate.getFullYear();
    const month = currentDate.getMonth();
    const start = new Date(year, month, 1);
    const end = new Date(year, month + 1, 0);
    return { start, end };
  };

  // Filter bookings to current month + search query
  const getMonthBookings = () => {
    const { start, end } = getMonthRange();
    const startStr = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-${String(start.getDate()).padStart(2, '0')}`;
    const endStr = `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, '0')}-${String(end.getDate()).padStart(2, '0')}`;

    let filtered = allBookings.filter(booking => {
      const bookingDate = booking.booking_date.split('T')[0];
      return bookingDate >= startStr && bookingDate <= endStr;
    });

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      filtered = filtered.filter(booking =>
        booking.customer_name?.toLowerCase().includes(q) ||
        booking.customer_email?.toLowerCase().includes(q) ||
        booking.customer_phone?.includes(q) ||
        booking.service_name?.toLowerCase().includes(q)
      );
    }

    return filtered.sort((a, b) => {
      const aCompleted = a.status === 'completed' || a.status === 'cancelled';
      const bCompleted = b.status === 'completed' || b.status === 'cancelled';
      if (aCompleted && !bCompleted) return 1;
      if (!aCompleted && bCompleted) return -1;
      return new Date(a.booking_date + 'T' + (a.start_time || '00:00')) - new Date(b.booking_date + 'T' + (b.start_time || '00:00'));
    });
  };

  // Get calendar grid days for month view (includes padding days from prev/next months)
  const getMonthGridDays = () => {
    const year = currentDate.getFullYear();
    const month = currentDate.getMonth();
    const firstDay = new Date(year, month, 1);
    const startDate = new Date(firstDay);
    startDate.setDate(startDate.getDate() - firstDay.getDay());
    const days = [];
    const current = new Date(startDate);
    for (let i = 0; i < 42; i++) {
      days.push(new Date(current));
      current.setDate(current.getDate() + 1);
    }
    return days;
  };

  // Recompute filtered bookings when week/month or search changes
  useEffect(() => {
    setFilteredBookings(calendarView === 'month' ? getMonthBookings() : getWeekBookings());
  }, [currentDate, allBookings, searchQuery, calendarView]);

  const [collapsedCompleted, setCollapsedCompleted] = useState(true);

  const handleSearchBookings = (query) => {
    setSearchQuery(query);
  };

  // Booking card for sidebar list
  const BookingCard = ({ booking, selectedBooking, setSelectedBooking, setBookingNotes, setShowBookingModal, setEditingNotes, formatTime, handleCompleteBooking, setIsEditingBooking, setEditingBookingId, setNewBooking, setShowCreateBookingModal, compact }) => {
    const isCompleted = booking.status === 'completed' || booking.status === 'cancelled';
    // Flag bookings that are past their date but still "confirmed" (not yet marked complete)
    const isPastDue = !isCompleted && booking.status === 'confirmed' && booking.booking_date && (() => {
      const p = booking.booking_date.toString().slice(0, 10).split('-');
      return new Date(p[0], p[1] - 1, p[2]) < new Date(new Date().toDateString());
    })();
    return (
      <div
        className={`w-full rounded-lg border transition-all ${
          selectedBooking?.id === booking.id
            ? 'bg-blue-50 border-blue-300'
            : isCompleted
            ? 'bg-gray-50 border-gray-100 opacity-60'
            : isPastDue
            ? 'bg-orange-50 border-orange-300'
            : 'bg-white border-gray-200 hover:border-gray-300'
        } ${compact ? 'p-2' : 'p-3'}`}
      >
        <div className="flex items-start justify-between mb-1">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <p className={`font-semibold text-gray-900 truncate ${compact ? 'text-xs' : 'text-sm'}`}>
                {booking.recurring_plan_id && <span className="text-amber-500 mr-1" title="Recurring customer">★</span>}{booking.customer_name}
              </p>
              {isPastDue && (
                <span className="text-xs bg-orange-100 text-orange-700 px-1.5 py-0.5 rounded-full font-semibold flex-shrink-0">
                  Past Due
                </span>
              )}
            </div>
            {!compact && (
              <p className="text-xs text-gray-600 truncate">
                {booking.items?.[0]?.service_name || 'Service'}
              </p>
            )}
          </div>
          <span className={`px-2 py-0.5 text-xs rounded-full flex-shrink-0 ${
            booking.status === 'confirmed' ? 'bg-green-100 text-green-700' :
            booking.status === 'completed' ? 'bg-gray-100 text-gray-500' :
            booking.status === 'in_progress' ? 'bg-blue-100 text-blue-700' :
            booking.status === 'pending' ? 'bg-yellow-100 text-yellow-700' :
            booking.status === 'cancelled' ? 'bg-red-100 text-red-500' :
            'bg-gray-100 text-gray-700'
          }`}>
            {booking.status === 'completed' ? '✓' : booking.status}
          </span>
        </div>

        {!compact && (
          <div className="space-y-1 mb-2">
            <div className="flex items-center gap-2 text-xs text-gray-600">
              <Calendar className="w-3 h-3" />
              {(() => { const p = booking.booking_date.toString().slice(0,10).split('-'); return new Date(p[0], p[1]-1, p[2]).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }); })()}
            </div>
            <div className="flex items-center gap-2 text-xs text-gray-600">
              <Clock className="w-3 h-3" />
              {formatTime(booking.start_time)} - {formatTime(booking.end_time)}
            </div>
            {booking.employee_name && (
              <div className="flex items-center gap-2 text-xs text-gray-600">
                <User className="w-3 h-3" />
                {booking.employee_name}
              </div>
            )}
          </div>
        )}

        <div className={`grid gap-1 ${compact ? 'grid-cols-1' : 'grid-cols-3'}`}>
          <button
            type="button"
            onClick={() => {
              setSelectedBooking(booking);
              setBookingNotes(booking.job_notes || '');
              setShowBookingModal(true);
              setEditingNotes(false);
            }}
            className={`px-2 py-1.5 bg-blue-600 text-white text-xs font-medium rounded hover:bg-blue-700 transition ${compact ? '' : ''}`}
          >
            View
          </button>
          {!compact && (
            <>
              {canEditB(booking) && (
              <button
                type="button"
                onClick={() => {
                  setIsEditingBooking(true);
                  setEditingBookingId(booking.id);
                  setSendUpdateEmail(false);
                  // Pre-fill the price input from the booking's primary line so what's shown
                  // reflects what's actually saved (which may already be a custom price). If
                  // the saved price differs from the service's catalog price, treat as "touched"
                  // Split saved items by the is_addon flag the backend now persists. Legacy
                  // rows (is_addon null/missing) fall through to the "main" bucket since
                  // they predate add-on splitting; the user can re-categorize on save.
                  const items = booking.items || [];
                  const mains = items.filter(i => !i.is_addon)
                    .map(i => buildServiceLine(i.service_id, i.price ?? i.service_price, i.description ?? '', i.service_name));
                  const addons = items.filter(i => i.is_addon)
                    .map(i => buildServiceLine(i.service_id, i.price ?? i.service_price, i.description ?? '', i.service_name));
                  const editForm = {
                    customerId: booking.customer_id,
                    customerName: booking.customer_name,
                    customerEmail: booking.customer_email || '',
                    customerPhone: booking.customer_phone || '',
                    customerAddress: booking.customer_address || '',
                    mainServices: mains,
                    additionalServices: addons,
                    employeeId: booking.employee_id ? String(booking.employee_id) : '',
                    groupId: booking.group_id ? String(booking.group_id) : '',
                    bookingDate: booking.booking_date.split('T')[0],
                    startTime: (booking.start_time || '').slice(0, 5),
                    notes: booking.job_notes || booking.customer_notes || '',
                    referralSource: '',
                  };
                  setNewBooking(editForm);
                  setBookingFormSnapshot(JSON.stringify(editForm));
                  setShowCreateBookingModal(true);
                }}
                className="px-2 py-1.5 bg-amber-600 text-white text-xs font-medium rounded hover:bg-amber-700 transition"
              >
                Edit
              </button>
              )}
              {canEditB(booking) && (
              <button
                type="button"
                onClick={() => handleCompleteBooking(booking.id)}
                className={`px-2 py-1.5 text-xs font-medium rounded transition ${
                  booking.status === 'completed'
                    ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
                    : 'bg-green-600 text-white hover:bg-green-700'
                }`}
                disabled={booking.status === 'completed'}
              >
                {booking.status === 'completed' ? '✓' : 'Done'}
              </button>
              )}
            </>
          )}
        </div>
      </div>
    );
  };

  const MiniCalendar = () => {
    const [pickerDate, setPickerDate] = useState(new Date(currentDate));
    
    const getMonthDays = () => {
      const year = pickerDate.getFullYear();
      const month = pickerDate.getMonth();
      const firstDay = new Date(year, month, 1);
      const startDate = new Date(firstDay);
      startDate.setDate(startDate.getDate() - firstDay.getDay());
      const days = [];
      const currentDay = new Date(startDate);
      for (let i = 0; i < 42; i++) {
        days.push(new Date(currentDay));
        currentDay.setDate(currentDay.getDate() + 1);
      }
      return days;
    };
    
    const monthDays = getMonthDays();
    
    return (
      <div className="absolute top-full left-0 mt-2 bg-white rounded-xl shadow-2xl border border-gray-200 p-4 z-50 w-80">
        <div className="flex items-center justify-between mb-4">
          <button
            type="button"
            onClick={() => {
              const newDate = new Date(pickerDate);
              newDate.setMonth(pickerDate.getMonth() - 1);
              setPickerDate(newDate);
            }}
            className="p-1 hover:bg-gray-100 rounded"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
          <div className="font-bold text-gray-900">
            {pickerDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}
          </div>
          <button
            type="button"
            onClick={() => {
              const newDate = new Date(pickerDate);
              newDate.setMonth(pickerDate.getMonth() + 1);
              setPickerDate(newDate);
            }}
            className="p-1 hover:bg-gray-100 rounded"
          >
            <ChevronRight className="w-5 h-5" />
          </button>
        </div>
        
        <div className="grid grid-cols-7 gap-1 mb-2">
          {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(day => (
            <div key={day} className="text-center text-xs font-medium text-gray-600 py-1">
              {day}
            </div>
          ))}
        </div>
        
        <div className="grid grid-cols-7 gap-1">
          {monthDays.map((day, idx) => {
            const isCurrentMonth = day.getMonth() === pickerDate.getMonth();
            const isToday = day.toDateString() === new Date().toDateString();
            const isSelected = day.toDateString() === currentDate.toDateString();
            
            return (
              <button
                key={idx}
                type="button"
                onClick={() => {
                  const selectedDate = new Date(day.getFullYear(), day.getMonth(), day.getDate());
                  setCurrentDate(selectedDate);
                  setShowDatePicker(false);
                }}
                className={`
                  p-2 text-sm rounded-lg transition
                  ${!isCurrentMonth ? 'text-gray-300' : 'text-gray-900'}
                  ${isToday ? 'bg-blue-100 font-bold' : ''}
                  ${isSelected ? 'bg-blue-600 text-white' : 'hover:bg-gray-100'}
                `}
              >
                {day.getDate()}
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div className="flex flex-col gap-4 md:flex-row md:gap-6">
      <div className="hidden md:flex w-80 bg-white rounded-xl shadow-sm border border-gray-200 flex-col h-[calc(100vh-140px)]">
        <div className="p-4 border-b border-gray-200">
          <h3 className="font-bold text-gray-900 mb-1">
            {calendarView === 'month' ? "This Month's Bookings" : "This Week's Bookings"}
          </h3>
          <p className="text-xs text-gray-500 mb-3">
            {calendarView === 'month'
              ? currentDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
              : (() => {
                  const { start, end } = getWeekRange();
                  return `${start.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} — ${end.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
                })()}
          </p>
          <div className="relative">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => handleSearchBookings(e.target.value)}
              placeholder="Search bookings..."
              className="w-full pl-9 pr-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:border-blue-500"
            />
          </div>
        </div>
        
        <div className="flex-1 overflow-y-auto">
          {filteredBookings.length === 0 ? (
            <div className="p-8 text-center text-gray-500">
              <Calendar className="w-12 h-12 mx-auto mb-3 text-gray-300" />
              <p className="text-sm">No bookings found</p>
            </div>
          ) : (
            <div className="p-2 space-y-2">
              {(() => {
                const activeBookings = filteredBookings.filter(b => b.status !== 'completed' && b.status !== 'cancelled');
                const completedBookings = filteredBookings.filter(b => b.status === 'completed' || b.status === 'cancelled');
                return (
                  <>
                    {activeBookings.map((booking) => (
                      <BookingCard key={booking.id} booking={booking} selectedBooking={selectedBooking} setSelectedBooking={setSelectedBooking} setBookingNotes={setBookingNotes} setShowBookingModal={setShowBookingModal} setEditingNotes={setEditingNotes} formatTime={formatTime} handleCompleteBooking={handleCompleteBooking} setIsEditingBooking={setIsEditingBooking} setEditingBookingId={setEditingBookingId} setNewBooking={setNewBooking} setShowCreateBookingModal={setShowCreateBookingModal} compact={false} />
                    ))}
                    {completedBookings.length > 0 && (
                      <>
                        <button
                          onClick={() => setCollapsedCompleted(!collapsedCompleted)}
                          className="w-full flex items-center justify-between px-3 py-2 text-xs font-semibold text-gray-500 uppercase tracking-wide hover:text-gray-700 transition"
                        >
                          <span>Completed ({completedBookings.length})</span>
                          <ChevronDown className={`w-4 h-4 transition-transform ${collapsedCompleted ? '' : 'rotate-180'}`} />
                        </button>
                        {!collapsedCompleted && completedBookings.map((booking) => (
                          <BookingCard key={booking.id} booking={booking} selectedBooking={selectedBooking} setSelectedBooking={setSelectedBooking} setBookingNotes={setBookingNotes} setShowBookingModal={setShowBookingModal} setEditingNotes={setEditingNotes} formatTime={formatTime} handleCompleteBooking={handleCompleteBooking} setIsEditingBooking={setIsEditingBooking} setEditingBookingId={setEditingBookingId} setNewBooking={setNewBooking} setShowCreateBookingModal={setShowCreateBookingModal} compact={true} />
                        ))}
                      </>
                    )}
                  </>
                );
              })()}
            </div>
          )}
        </div>
      </div>

      <div className="w-full md:flex-1 bg-white rounded-xl shadow-sm border border-gray-200 flex flex-col overflow-hidden h-[75vh] md:h-[calc(100vh-140px)]">
        {/* Mobile-only navigation strip */}
        <div className="md:hidden flex-shrink-0 p-4 border-b border-gray-200 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => { const d = new Date(currentDate); if (calendarView === 'month') d.setMonth(d.getMonth()-1); else if (calendarView === 'day') d.setDate(d.getDate()-1); else d.setDate(d.getDate()-7); setCurrentDate(d); }}
              className="p-2 hover:bg-gray-100 rounded-lg transition"
            >
              <ChevronLeft className="w-5 h-5 text-gray-600" />
            </button>
            <span className="text-sm font-bold text-gray-900 text-center flex-1">
              {calendarView === 'day'
                ? currentDate.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
                : calendarView === 'month'
                ? currentDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
                : (() => { const s = new Date(currentDate); s.setDate(s.getDate() - s.getDay()); const e = new Date(s); e.setDate(e.getDate()+6); return `${s.toLocaleDateString('en-US',{month:'short',day:'numeric'})} – ${e.toLocaleDateString('en-US',{month:'short',day:'numeric'})}`; })()}
            </span>
            <button
              type="button"
              onClick={() => { const d = new Date(currentDate); if (calendarView === 'month') d.setMonth(d.getMonth()+1); else if (calendarView === 'day') d.setDate(d.getDate()+1); else d.setDate(d.getDate()+7); setCurrentDate(d); }}
              className="p-2 hover:bg-gray-100 rounded-lg transition"
            >
              <ChevronRight className="w-5 h-5 text-gray-600" />
            </button>
          </div>
          <div className="flex items-center justify-between gap-2">
            <div className="flex bg-gray-100 rounded-lg p-1 gap-0.5">
              {['day','week','month'].map(v => (
                <button key={v} type="button" onClick={() => setCalendarView(v)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium transition ${calendarView===v ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600'}`}>
                  {v.charAt(0).toUpperCase()+v.slice(1)}
                </button>
              ))}
            </div>
            {canCreate && (
            <button
              type="button"
              onClick={() => { setBookingFormSnapshot(JSON.stringify(newBooking)); setShowCreateBookingModal(true); }}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-gradient-to-r from-blue-600 to-amber-600 text-white rounded-lg text-xs font-semibold hover:shadow-md transition-all"
            >
              <Plus className="w-4 h-4" />
              Booking
            </button>
            )}
          </div>
        </div>

        {/* Desktop controls */}
        <div className="hidden md:flex items-center justify-between gap-x-4 gap-y-3 flex-wrap mb-0 flex-shrink-0 p-6 pb-0">
          <div className="flex items-center gap-x-4 gap-y-2 flex-wrap min-w-0">
            <div className="relative" ref={datePickerRef}>
              <button
                type="button"
                onClick={() => setShowDatePicker(!showDatePicker)}
                className="flex items-center gap-2 text-2xl font-bold text-gray-900 hover:bg-gray-50 px-3 py-2 rounded-lg transition"
              >
                {currentDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}
                <ChevronDown className="w-5 h-5" />
              </button>
              {showDatePicker && <MiniCalendar />}
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  const newDate = new Date(currentDate);
                  if (calendarView === 'month') {
                    newDate.setMonth(currentDate.getMonth() - 1);
                  } else if (calendarView === 'day') {
                    newDate.setDate(currentDate.getDate() - 1);
                  } else {
                    newDate.setDate(currentDate.getDate() - 7);
                  }
                  setCurrentDate(newDate);
                }}
                className="p-2 hover:bg-gray-100 rounded-lg transition"
              >
                <ChevronLeft className="w-5 h-5 text-gray-600" />
              </button>
              <button
                type="button"
                onClick={() => setCurrentDate(new Date())}
                className="px-3 py-2 bg-gray-100 hover:bg-gray-200 rounded-lg text-sm font-medium transition"
              >
                Today
              </button>
              <button
                type="button"
                onClick={() => {
                  const newDate = new Date(currentDate);
                  if (calendarView === 'month') {
                    newDate.setMonth(currentDate.getMonth() + 1);
                  } else if (calendarView === 'day') {
                    newDate.setDate(currentDate.getDate() + 1);
                  } else {
                    newDate.setDate(currentDate.getDate() + 7);
                  }
                  setCurrentDate(newDate);
                }}
                className="p-2 hover:bg-gray-100 rounded-lg transition"
              >
                <ChevronRight className="w-5 h-5 text-gray-600" />
              </button>
            </div>
            <div className="flex flex-col items-end gap-1">
              <div className="flex items-center gap-1.5 text-xs text-gray-500">
                <span>Default:</span>
                <button
                  type="button"
                  onClick={() => { localStorage.setItem('calendarDefaultView', 'week'); setCalendarView('week'); }}
                  className={`px-2 py-0.5 rounded text-xs font-medium transition ${calendarView !== 'month' ? 'bg-blue-100 text-blue-700' : 'hover:bg-gray-100 text-gray-500'}`}
                >
                  Week
                </button>
                <button
                  type="button"
                  onClick={() => { localStorage.setItem('calendarDefaultView', 'month'); setCalendarView('month'); }}
                  className={`px-2 py-0.5 rounded text-xs font-medium transition ${calendarView === 'month' ? 'bg-blue-100 text-blue-700' : 'hover:bg-gray-100 text-gray-500'}`}
                >
                  Month
                </button>
              </div>
              <div className="flex items-center gap-2">
                {employees && employees.length > 0 && (
                  <div className="relative group">
                    <div className="flex items-center gap-1.5 px-2.5 py-1.5 bg-gray-100 rounded-lg cursor-default select-none">
                      <Palette className="w-3.5 h-3.5 text-gray-500" />
                      <span className="text-xs font-medium text-gray-600">Team</span>
                    </div>
                    {/* Hover legend — appears above the pill */}
                    <div className="absolute bottom-full right-0 mb-2 w-48 bg-white border border-gray-200 rounded-lg shadow-lg p-3 z-50 pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity duration-150">
                      <p className="text-[10px] font-semibold text-gray-400 uppercase tracking-wide mb-2">Team Colors</p>
                      <div className="space-y-1.5">
                        {employees.map(employee => (
                          <div key={employee.id} className="flex items-center gap-2">
                            <div className="w-3 h-3 rounded-full flex-shrink-0" style={{ backgroundColor: employee.color || '#3b82f6' }} />
                            <span className="text-xs text-gray-700 truncate">{employee.name}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
                <div className="flex bg-gray-100 rounded-lg p-1">
                  <button
                    type="button"
                    onClick={() => setCalendarView('day')}
                    className={`md:hidden flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium transition ${
                      calendarView === 'day'
                        ? 'bg-white text-gray-900 shadow-sm'
                        : 'text-gray-600 hover:text-gray-900'
                    }`}
                  >
                    Day
                  </button>
                  <button
                    type="button"
                    onClick={() => setCalendarView('week')}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium transition ${
                      calendarView === 'week'
                        ? 'bg-white text-gray-900 shadow-sm'
                        : 'text-gray-600 hover:text-gray-900'
                    }`}
                  >
                    <List className="w-4 h-4" />
                    Week
                  </button>
                  <button
                    type="button"
                    onClick={() => setCalendarView('month')}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium transition ${
                      calendarView === 'month'
                        ? 'bg-white text-gray-900 shadow-sm'
                        : 'text-gray-600 hover:text-gray-900'
                    }`}
                  >
                    <LayoutGrid className="w-4 h-4" />
                    Month
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3 flex-shrink-0">
            {canCreate && (
            <button
              type="button"
              onClick={() => {
                setBookingFormSnapshot(JSON.stringify(newBooking));
                setShowCreateBookingModal(true);
              }}
              className="flex items-center gap-2 whitespace-nowrap px-4 py-2 bg-gradient-to-r from-blue-600 to-amber-600 text-white rounded-lg font-semibold hover:shadow-lg transition-all"
            >
              <Plus className="w-5 h-5" />
              Create Booking
            </button>
            )}
          </div>
        </div>

        {/* Time-off strip for the current view (day / week / month). */}
        {(() => {
          const d = new Date(currentDate);
          let rs, re;
          if (calendarView === 'day') { rs = new Date(d); re = new Date(d); }
          else if (calendarView === 'month') { rs = new Date(d.getFullYear(), d.getMonth(), 1); re = new Date(d.getFullYear(), d.getMonth() + 1, 0); }
          else { rs = new Date(d); rs.setDate(d.getDate() - d.getDay()); re = new Date(rs); re.setDate(rs.getDate() + 6); }
          const iso = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
          const rangeStart = iso(rs), rangeEnd = iso(re);
          const off = calTimeOff.filter(t => String(t.start_date).slice(0, 10) <= rangeEnd && String(t.end_date).slice(0, 10) >= rangeStart);
          if (off.length === 0) return null;
          const fmt = (x) => new Date(String(x).slice(0, 10) + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
          return (
            <div className="mx-3 mb-2 flex flex-wrap gap-2">
              {off.map(t => (
                <span key={t.id} className="inline-flex items-center gap-1 bg-amber-100 text-amber-800 text-xs font-semibold px-2.5 py-1 rounded-full">
                  🌴 {t.employee_name || 'Employee'} off {fmt(t.start_date)}{String(t.start_date).slice(0, 10) !== String(t.end_date).slice(0, 10) ? `–${fmt(t.end_date)}` : ''}{t.reason ? ` · ${t.reason}` : ''}
                </span>
              ))}
            </div>
          );
        })()}

        {calendarView === 'week' && (
          <>
          {/* Mobile: vertical day-by-day agenda for the week */}
          <div className="md:hidden flex-1 overflow-y-auto p-3 space-y-4">
            {[0,1,2,3,4,5,6].map(offset => {
              const base = new Date(currentDate);
              base.setDate(base.getDate() - base.getDay() + offset);
              const dateStr = `${base.getFullYear()}-${String(base.getMonth()+1).padStart(2,'0')}-${String(base.getDate()).padStart(2,'0')}`;
              const today = new Date();
              const isToday = base.toDateString() === today.toDateString();
              const dayBookings = allBookings.filter(b => b.booking_date.split('T')[0] === dateStr).sort((a,b) => a.start_time.localeCompare(b.start_time));
              return (
                <div key={offset} ref={isToday ? mobileTodayRef : null}>
                  <div className={`text-xs font-bold uppercase mb-2 px-1 ${isToday ? 'text-blue-600' : 'text-gray-500'}`}>
                    {base.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })}
                    {isToday && <span className="ml-2 bg-blue-100 text-blue-700 px-1.5 py-0.5 rounded-full normal-case">Today</span>}
                  </div>
                  {dayBookings.length === 0
                    ? <p className="text-xs text-gray-400 px-1 pb-2">No bookings</p>
                    : dayBookings.map(booking => (
                      <BookingCard key={booking.id} booking={booking} selectedBooking={selectedBooking} setSelectedBooking={setSelectedBooking} setBookingNotes={setBookingNotes} setShowBookingModal={setShowBookingModal} setEditingNotes={setEditingNotes} formatTime={formatTime} handleCompleteBooking={handleCompleteBooking} setIsEditingBooking={setIsEditingBooking} setEditingBookingId={setEditingBookingId} setNewBooking={setNewBooking} setShowCreateBookingModal={setShowCreateBookingModal} compact={false} />
                    ))
                  }
                </div>
              );
            })}
          </div>
          {/* Desktop: time grid */}
          <div className="hidden md:flex border border-gray-200 rounded-lg flex-1 flex-col overflow-hidden">
            <div className="flex-1 overflow-auto time-slots-container scroll-smooth">
              <div className="grid grid-cols-8 border-b border-gray-200 sticky top-0 bg-white z-20 min-w-[640px]">
                <div className="bg-gray-50 p-3 text-sm font-medium text-gray-500 border-r border-gray-200">
                  Time
                </div>
                {[0, 1, 2, 3, 4, 5, 6].map((offset) => {
                  const year = currentDate.getFullYear();
                  const month = currentDate.getMonth();
                  const day = currentDate.getDate();
                  const baseDate = new Date(year, month, day);
                  const dayOfWeek = baseDate.getDay();
                  const date = new Date(year, month, day - dayOfWeek + offset);
                  const today = new Date();
                  const isToday = date.getFullYear() === today.getFullYear() &&
                                 date.getMonth() === today.getMonth() &&
                                 date.getDate() === today.getDate();

                  return (
                    <div
                      key={offset}
                      className={`bg-gray-50 p-3 text-center ${
                        isToday ? 'bg-blue-50' : ''
                      } ${offset !== 6 ? 'border-r border-gray-200' : ''}`}
                    >
                      <div className="text-xs text-gray-500 mb-1">
                        {date.toLocaleDateString('en-US', { weekday: 'short' })}
                      </div>
                      <div className={`text-lg font-bold ${
                        isToday ? 'text-blue-600' : 'text-gray-900'
                      }`}>
                        {date.getDate()}
                      </div>
                    </div>
                  );
                })}
              </div>

              {(() => {
                // A booking whose end_time is chronologically before its start_time ran
                // past midnight (e.g. 6pm + 8 hours = 2am), so it's split into two render
                // segments here: one filling to midnight on the start date, one picking up
                // at midnight on the next date — otherwise it rendered as a single bar with
                // negative height on the start day alone, invisible past the day boundary.
                const weekBookingSegments = [];
                allBookings.forEach(booking => {
                  if (!booking.start_time || !booking.end_time) return;
                  const dateStr = booking.booking_date.split('T')[0];
                  const [startHour, startMin] = booking.start_time.split(':').map(Number);
                  const [endHour, endMin] = booking.end_time.split(':').map(Number);
                  const startMinutes = startHour * 60 + startMin;
                  const endMinutes = endHour * 60 + endMin;

                  if (endMinutes > startMinutes) {
                    weekBookingSegments.push({ booking, dateStr, startMinutes, durationMinutes: endMinutes - startMinutes, continuesNextDay: false, isContinuation: false });
                  } else {
                    weekBookingSegments.push({ booking, dateStr, startMinutes, durationMinutes: 1440 - startMinutes, continuesNextDay: true, isContinuation: false });
                    const next = new Date(`${dateStr}T00:00:00`);
                    next.setDate(next.getDate() + 1);
                    const nextDateStr = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-${String(next.getDate()).padStart(2, '0')}`;
                    weekBookingSegments.push({ booking, dateStr: nextDateStr, startMinutes: 0, durationMinutes: endMinutes, continuesNextDay: false, isContinuation: true });
                  }
                });

                return [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23].map((hour) => (
                  <div key={hour} className="grid grid-cols-8 border-b border-gray-100 min-w-[640px]">
                    <div className="bg-gray-50 p-3 text-sm text-gray-600 border-r border-gray-200">
                      {hour === 0 ? '12:00 AM' : hour < 12 ? `${hour}:00 AM` : hour === 12 ? '12:00 PM' : `${hour - 12}:00 PM`}
                    </div>
                    {[0, 1, 2, 3, 4, 5, 6].map((offset) => {
                      const year = currentDate.getFullYear();
                      const month = currentDate.getMonth();
                      const day = currentDate.getDate();
                      const baseDate = new Date(year, month, day);
                      const dayOfWeek = baseDate.getDay();
                      const date = new Date(year, month, day - dayOfWeek + offset);
                      const dateStr = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

                      const daySegments = weekBookingSegments.filter(seg =>
                        seg.dateStr === dateStr && Math.floor(seg.startMinutes / 60) === hour
                      );

                      return (
                        <div
                          key={offset}
                          className={`p-2 min-h-[80px] hover:bg-gray-50 transition relative ${offset !== 6 ? 'border-r border-gray-200' : ''}`}
                        >
                          {daySegments.map((seg, segIndex) => {
                            const booking = seg.booking;
                            const startMin = seg.startMinutes % 60;
                            const heightPerMinute = 80 / 60;
                            const blockHeight = seg.durationMinutes * heightPerMinute;
                            const topOffset = startMin * heightPerMinute;
                            const employee = employees?.find(emp => emp.id === booking.employee_id);
                            const employeeColor = employee?.color || '#3b82f6';
                            const employeeName = employee?.name || 'Unassigned';
                            const total = daySegments.length;
                            const colWidthPct = 100 / total;
                            const leftPct = (segIndex / total) * 100;
                            // One continuous bar split across the midnight line reads as
                            // such when the split edge isn't rounded off on either half.
                            const roundingClass = seg.continuesNextDay ? 'rounded-t' : seg.isContinuation ? 'rounded-b' : 'rounded';

                            return (
                              <button
                                key={booking.id + (seg.isContinuation ? '-cont' : '')}
                                type="button"
                                onClick={() => {
                                  setSelectedBooking(booking);
                                  setBookingNotes(booking.job_notes || '');
                                  setShowBookingModal(true);
                                  setEditingNotes(false);
                                }}
                                className={`absolute ${roundingClass} text-white text-xs cursor-pointer hover:brightness-110 active:scale-[0.98] transition-all overflow-hidden shadow-md border-l-4 z-10`}
                                style={{
                                  top: `${topOffset}px`,
                                  height: `${Math.max(blockHeight, 40)}px`,
                                  backgroundColor: employeeColor,
                                  borderLeftColor: employeeColor,
                                  filter: 'brightness(0.95)',
                                  left: `calc(${leftPct}% + 4px)`,
                                  width: `calc(${colWidthPct}% - 8px)`
                                }}
                              >
                                <div className="p-2 h-full flex flex-col pointer-events-none">
                                  <div className="font-semibold truncate">
                                    {seg.isContinuation ? '↳ ' : ''}{booking.recurring_plan_id ? '★ ' : ''}{booking.customer_name}
                                  </div>
                                  <div className="truncate opacity-90 text-[10px]">
                                    {booking.items?.[0]?.service_name}
                                  </div>
                                  <div className="flex items-center gap-1 mt-auto">
                                    <User className="w-3 h-3 opacity-75" />
                                    <span className="text-[10px] opacity-90 truncate">{employeeName}</span>
                                  </div>
                                  <div className="text-[10px] opacity-75">
                                    {formatTime(booking.start_time)} - {formatTime(booking.end_time)}
                                  </div>
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      );
                    })}
                  </div>
                ));
              })()}
            </div>
          </div>
          </>
        )}

        {calendarView === 'month' && (
          <>
          {/* Mobile: vertical list — days with bookings only */}
          {(() => {
            const monthDays = getMonthGridDays().filter(d => d.getMonth() === currentDate.getMonth());
            const daysWithBookings = monthDays.map(day => {
              const dateStr = `${day.getFullYear()}-${String(day.getMonth()+1).padStart(2,'0')}-${String(day.getDate()).padStart(2,'0')}`;
              return { day, dateStr, bookings: allBookings.filter(b => b.booking_date.split('T')[0] === dateStr).sort((a,b) => a.start_time.localeCompare(b.start_time)) };
            }).filter(d => d.bookings.length > 0);
            const today = new Date();
            return (
              <div className="md:hidden flex-1 overflow-y-auto p-3 space-y-4">
                {daysWithBookings.length === 0 ? (
                  <div className="p-8 text-center text-gray-500">
                    <Calendar className="w-12 h-12 mx-auto mb-3 text-gray-300" />
                    <p className="text-sm">No bookings this month</p>
                  </div>
                ) : daysWithBookings.map(({ day, bookings }) => {
                  const isToday = day.toDateString() === today.toDateString();
                  return (
                    <div key={day.toISOString()}>
                      <div className={`text-xs font-bold uppercase mb-2 px-1 ${isToday ? 'text-blue-600' : 'text-gray-500'}`}>
                        {day.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })}
                        {isToday && <span className="ml-2 bg-blue-100 text-blue-700 px-1.5 py-0.5 rounded-full normal-case">Today</span>}
                      </div>
                      {bookings.map(booking => (
                        <BookingCard key={booking.id} booking={booking} selectedBooking={selectedBooking} setSelectedBooking={setSelectedBooking} setBookingNotes={setBookingNotes} setShowBookingModal={setShowBookingModal} setEditingNotes={setEditingNotes} formatTime={formatTime} handleCompleteBooking={handleCompleteBooking} setIsEditingBooking={setIsEditingBooking} setEditingBookingId={setEditingBookingId} setNewBooking={setNewBooking} setShowCreateBookingModal={setShowCreateBookingModal} compact={false} />
                      ))}
                    </div>
                  );
                })}
              </div>
            );
          })()}
          {/* Desktop: month grid */}
          <div className="hidden md:flex border border-gray-200 rounded-lg flex-1 flex-col overflow-hidden">
            <div className="overflow-x-auto flex-1 flex flex-col">
            <div className="grid grid-cols-7 border-b border-gray-200 bg-gray-50 min-w-[420px]">
              {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(day => (
                <div key={day} className={`p-3 text-center text-sm font-medium text-gray-600 ${day !== 'Sat' ? 'border-r border-gray-200' : ''}`}>
                  {day}
                </div>
              ))}
            </div>
            <div className="flex-1 overflow-y-auto">
              <div className="grid grid-cols-7 auto-rows-fr min-w-[420px]" style={{ minHeight: '100%' }}>
                {getMonthGridDays().map((day, idx) => {
                  const isCurrentMonth = day.getMonth() === currentDate.getMonth();
                  const today = new Date();
                  const isToday = day.getFullYear() === today.getFullYear() &&
                                 day.getMonth() === today.getMonth() &&
                                 day.getDate() === today.getDate();
                  const dateStr = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
                  const dayBookings = allBookings.filter(b => b.booking_date.split('T')[0] === dateStr);
                  const maxVisible = 3;

                  return (
                    <div
                      key={idx}
                      className={`min-h-[110px] p-1.5 border-b border-r border-gray-100 ${
                        !isCurrentMonth ? 'bg-gray-50' : 'bg-white'
                      } ${isToday ? 'bg-blue-50/50' : ''}`}
                    >
                      <div className={`text-sm font-medium mb-1 px-1 ${
                        isToday
                          ? 'text-white bg-blue-600 rounded-full w-7 h-7 flex items-center justify-center'
                          : !isCurrentMonth
                          ? 'text-gray-300'
                          : 'text-gray-900'
                      }`}>
                        {day.getDate()}
                      </div>
                      <div className="space-y-0.5">
                        {dayBookings.slice(0, maxVisible).map(booking => {
                          const employee = employees?.find(emp => emp.id === booking.employee_id);
                          const employeeColor = employee?.color || '#3b82f6';
                          const isCompleted = booking.status === 'completed' || booking.status === 'cancelled';
                          return (
                            <button
                              key={booking.id}
                              type="button"
                              onClick={() => {
                                setSelectedBooking(booking);
                                setBookingNotes(booking.job_notes || '');
                                setShowBookingModal(true);
                                setEditingNotes(false);
                              }}
                              className={`w-full text-left px-1.5 py-0.5 rounded text-[11px] font-medium truncate transition hover:brightness-110 ${
                                isCompleted ? 'opacity-50' : ''
                              }`}
                              style={{
                                backgroundColor: employeeColor + '20',
                                color: employeeColor,
                                borderLeft: `3px solid ${employeeColor}`
                              }}
                              title={`${booking.customer_name} — ${formatTime(booking.start_time)}`}
                            >
                              {formatTime(booking.start_time)} {booking.recurring_plan_id ? '★ ' : ''}{booking.customer_name}
                            </button>
                          );
                        })}
                        {dayBookings.length > maxVisible && (
                          <button
                            type="button"
                            onClick={() => {
                              setCurrentDate(new Date(day));
                              setCalendarView('week');
                            }}
                            className="w-full text-left px-1.5 py-0.5 text-[11px] font-medium text-blue-600 hover:text-blue-700 hover:bg-blue-50 rounded transition"
                          >
                            +{dayBookings.length - maxVisible} more
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
            </div>
          </div>
          </>
        )}

        {calendarView === 'day' && (() => {
          const dateStr = `${currentDate.getFullYear()}-${String(currentDate.getMonth()+1).padStart(2,'0')}-${String(currentDate.getDate()).padStart(2,'0')}`;
          const dayBookings = allBookings
            .filter(b => b.booking_date.split('T')[0] === dateStr)
            .sort((a, b) => a.start_time.localeCompare(b.start_time));
          return (
            <div className="flex-1 overflow-y-auto p-3 space-y-2">
              {dayBookings.length === 0 ? (
                <div className="p-8 text-center text-gray-500">
                  <Calendar className="w-12 h-12 mx-auto mb-3 text-gray-300" />
                  <p className="text-sm">No bookings for {currentDate.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })}</p>
                </div>
              ) : dayBookings.map(booking => (
                <BookingCard key={booking.id} booking={booking} selectedBooking={selectedBooking} setSelectedBooking={setSelectedBooking} setBookingNotes={setBookingNotes} setShowBookingModal={setShowBookingModal} setEditingNotes={setEditingNotes} formatTime={formatTime} handleCompleteBooking={handleCompleteBooking} setIsEditingBooking={setIsEditingBooking} setEditingBookingId={setEditingBookingId} setNewBooking={setNewBooking} setShowCreateBookingModal={setShowCreateBookingModal} compact={false} />
              ))}
            </div>
          );
        })()}
      </div>

      {showBookingModal && selectedBooking && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto">
            <div className="sticky top-0 bg-white border-b border-gray-200 px-6 pt-5 pb-4">
              <div className="flex items-start justify-between mb-3">
                <div>
                  <h2 className="text-2xl font-bold text-gray-900">Booking Details</h2>
                  <p className="text-sm text-gray-600 mt-1">Booking #{selectedBooking.booking_number}</p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setShowBookingModal(false);
                    setSelectedBooking(null);
                    setEditingNotes(false);
                    setEditingBudget(false);
                    setBookingUpsells(null);
                    setUpsellForId(null);
                  }}
                  className="p-1.5 hover:bg-gray-100 rounded-lg transition text-gray-400 hover:text-gray-600 flex-shrink-0"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                {selectedBooking.status !== 'completed' && canEditB(selectedBooking) && (
                  <button
                    type="button"
                    onClick={async () => {
                      await handleCompleteBooking(selectedBooking.id);
                      setShowBookingModal(false);
                    }}
                    className="flex items-center gap-1.5 px-3 py-1.5 bg-green-600 text-white rounded-lg text-sm font-medium hover:bg-green-700 transition"
                  >
                    <CheckCircle className="w-4 h-4" />
                    Mark Complete
                  </button>
                )}
                {canEditB(selectedBooking) && (
                <button
                  type="button"
                  onClick={() => {
                    setIsEditingBooking(true);
                    setEditingBookingId(selectedBooking.id);
                    setSendUpdateEmail(false);
                    // Same split as the calendar-event Edit button above: items with
                    // is_addon=true go in the Additional Services tab, the rest are mains.
                    const items = selectedBooking.items || [];
                    const mains = items.filter(i => !i.is_addon)
                      .map(i => buildServiceLine(i.service_id, i.price ?? i.service_price, i.description ?? '', i.service_name));
                    const addons = items.filter(i => i.is_addon)
                      .map(i => buildServiceLine(i.service_id, i.price ?? i.service_price, i.description ?? '', i.service_name));
                    const editForm = {
                      customerId: selectedBooking.customer_id,
                      customerName: selectedBooking.customer_name,
                      customerEmail: selectedBooking.customer_email || '',
                      customerPhone: selectedBooking.customer_phone || '',
                      customerAddress: selectedBooking.customer_address || '',
                      mainServices: mains,
                      additionalServices: addons,
                      employeeId: selectedBooking.employee_id ? String(selectedBooking.employee_id) : '',
                      groupId: selectedBooking.group_id ? String(selectedBooking.group_id) : '',
                      bookingDate: selectedBooking.booking_date.split('T')[0],
                      startTime: (selectedBooking.start_time || '').slice(0, 5),
                      notes: selectedBooking.job_notes || selectedBooking.customer_notes || '',
                      referralSource: '',
                    };
                    setNewBooking(editForm);
                    setBookingFormSnapshot(JSON.stringify(editForm));
                    setShowBookingModal(false);
                    setShowCreateBookingModal(true);
                  }}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-white border border-gray-300 text-gray-700 rounded-lg text-sm font-medium hover:bg-gray-50 transition"
                >
                  <Edit2 className="w-4 h-4" />
                  Edit
                </button>
                )}
                {selectedBooking.customer_email && canEditB(selectedBooking) && (
                  <button
                    type="button"
                    onClick={() => sendCardOnFileLink(selectedBooking.id)}
                    className="flex items-center gap-1.5 px-3 py-1.5 bg-amber-600 text-white rounded-lg text-sm font-medium hover:bg-amber-700 transition"
                  >
                    <CreditCard className="w-4 h-4" />
                    Send Card Link
                  </button>
                )}
                {/* Draft invoice: creates the invoice inside the merchant's own
                    processor and stops. Nothing is emailed to the customer. Hidden
                    unless a draft-capable processor is connected; Clover-only users
                    get an explanation instead, since Clover has no invoicing API.
                    The result banner renders below the action row. */}
                {!isStaffUser(user) && draftTargets.capable.length > 0 ? (
                  <div className="relative inline-flex">
                    <button
                      type="button"
                      disabled={draftingInvoiceFor === selectedBooking.id}
                      onClick={() => createDraftInvoice(selectedBooking)}
                      className="flex items-center gap-1.5 px-3 py-1.5 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-700 transition disabled:opacity-60 disabled:cursor-not-allowed"
                      title={`Create a draft invoice in ${processorLabels[draftTargets.capable[0]] || draftTargets.capable[0]} for review`}
                    >
                      <FileText className="w-4 h-4" />
                      {draftingInvoiceFor === selectedBooking.id
                        ? 'Creating draft…'
                        : `Draft Invoice in ${processorLabels[draftTargets.capable[0]] || draftTargets.capable[0]}`}
                    </button>
                    {/* More than one connected? Offer the others too. */}
                    {draftTargets.capable.length > 1 && (
                      <select
                        value=""
                        onChange={(e) => {
                          if (e.target.value) createDraftInvoice(selectedBooking, e.target.value);
                        }}
                        className="ml-1 px-2 py-1.5 border border-gray-300 rounded-lg text-sm bg-white text-gray-700"
                        title="Draft into a different processor"
                      >
                        <option value="">Other…</option>
                        {draftTargets.capable.slice(1).map(p => (
                          <option key={p} value={p}>{processorLabels[p] || p}</option>
                        ))}
                      </select>
                    )}
                  </div>
                ) : draftTargets.cloverOnly && (
                  <span className="px-3 py-1.5 text-xs text-gray-600 bg-gray-100 border border-gray-200 rounded-lg max-w-xs">
                    Clover has no invoicing API, so drafts can't be created there.
                    Connect Square, Stripe, PayPal or QuickBooks in Payment Settings.
                  </span>
                )}
                {canDeleteB(selectedBooking) && (
                <button
                  type="button"
                  onClick={() => deleteBooking(selectedBooking.id)}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-white border border-red-200 text-red-600 rounded-lg text-sm font-medium hover:bg-red-50 transition"
                >
                  <Trash2 className="w-4 h-4" />
                  Delete
                </button>
                )}
              </div>
              {/* Where the draft actually went. Rendered as a real link rather than
                  auto-opening a tab, which browsers block after an async call. */}
              {draftResult && (
                <div className="mt-3 flex items-start gap-3 p-3 bg-indigo-50 border border-indigo-200 rounded-lg">
                  <FileText className="w-4 h-4 text-indigo-600 mt-0.5 flex-shrink-0" />
                  <div className="text-sm text-indigo-900 flex-1">
                    {draftResult.alreadyExisted
                      ? `Invoice ${draftResult.invoiceNumber} was already drafted in ${draftResult.label}.`
                      : `Draft invoice ${draftResult.invoiceNumber} is waiting in ${draftResult.label}. The customer has not been emailed.`}
                    {draftResult.reviewUrl && (
                      <>
                        {' '}
                        <a
                          href={draftResult.reviewUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-semibold underline hover:text-indigo-700"
                        >
                          Open it in {draftResult.label}
                        </a>
                      </>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setDraftResult(null)}
                    className="text-indigo-400 hover:text-indigo-600"
                    title="Dismiss"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}
            </div>

            <div className="p-6 space-y-6">
              <div className="flex items-center gap-3">
                <select
                  value={selectedBooking.status}
                  disabled={!canEditB(selectedBooking)}
                  onChange={async (e) => {
                    const newStatus = e.target.value;
                    try {
                      const res = await authFetch(`${apiUrl}/api/bookings/${selectedBooking.id}/status`, {
                        method: 'PATCH',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ status: newStatus }),
                      });
                      const data = await res.json();
                      if (data.success) {
                        setSelectedBooking({ ...selectedBooking, status: newStatus });
                        setAllBookings(allBookings.map(b => b.id === selectedBooking.id ? { ...b, status: newStatus } : b));
                        setFilteredBookings(filteredBookings.map(b => b.id === selectedBooking.id ? { ...b, status: newStatus } : b));
                      }
                    } catch {}
                  }}
                  className={`px-3 py-1.5 rounded-full text-sm font-medium border-0 cursor-pointer focus:outline-none focus:ring-2 focus:ring-amber-500 ${
                    selectedBooking.status === 'confirmed' ? 'bg-green-100 text-green-700' :
                    selectedBooking.status === 'completed' ? 'bg-gray-100 text-gray-700' :
                    selectedBooking.status === 'pending' ? 'bg-yellow-100 text-yellow-700' :
                    selectedBooking.status === 'cancelled' ? 'bg-red-100 text-red-700' :
                    'bg-gray-100 text-gray-700'
                  }`}
                >
                  <option value="pending">Pending</option>
                  <option value="confirmed">Confirmed</option>
                  <option value="confirmed_card_on_file">Confirmed + Card on File</option>
                  <option value="completed">Completed</option>
                  <option value="cancelled">Cancelled</option>
                  <option value="no_show">No Show</option>
                </select>
              </div>

              <div className="bg-gray-50 rounded-xl p-4">
                <div className="flex items-center gap-2 mb-4">
                  <User className="w-5 h-5 text-gray-600" />
                  <h3 className="font-bold text-gray-900">Customer Information</h3>
                </div>
                <div className="space-y-3">
                  <div>
                    <label className="text-sm font-medium text-gray-600">Full Name</label>
                    <p className="text-gray-900 font-medium">{selectedBooking.customer_name}</p>
                  </div>
                  {selectedBooking.customer_email && (
                    <div>
                      <label className="text-sm font-medium text-gray-600 flex items-center gap-2">
                        <Mail className="w-4 h-4" />
                        Email
                      </label>
                      <p className="text-gray-900">{selectedBooking.customer_email}</p>
                    </div>
                  )}
                  {selectedBooking.customer_phone && (
                    <div>
                      <label className="text-sm font-medium text-gray-600 flex items-center gap-2">
                        <Phone className="w-4 h-4" />
                        Phone
                      </label>
                      <p className="text-gray-900">{selectedBooking.customer_phone}</p>
                    </div>
                  )}
                  {selectedBooking.customer_address && (
                    <div>
                      <label className="text-sm font-medium text-gray-600 flex items-center gap-2">
                        <MapPin className="w-4 h-4" />
                        Address
                      </label>
                      <p className="text-gray-900">{selectedBooking.customer_address}</p>
                    </div>
                  )}
                </div>
              </div>

              <div className="bg-blue-50 rounded-xl p-4">
                <div className="flex items-center gap-2 mb-4">
                  <Calendar className="w-5 h-5 text-blue-600" />
                  <h3 className="font-bold text-gray-900">Booking Details</h3>
                </div>
                <div className="grid md:grid-cols-2 gap-4">
                  <div>
                    <label className="text-sm font-medium text-gray-600">Date</label>
                    <p className="text-gray-900 font-medium">
                      {(() => { const p = selectedBooking.booking_date.toString().slice(0,10).split('-'); return new Date(p[0], p[1]-1, p[2]).toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }); })()}
                    </p>
                  </div>
                  <div>
                    <label className="text-sm font-medium text-gray-600 flex items-center gap-2">
                      <Clock className="w-4 h-4" />
                      Time
                    </label>
                    <p className="text-gray-900 font-medium">
                      {formatTime(selectedBooking.start_time)} - {formatTime(selectedBooking.end_time)}
                    </p>
                  </div>
                  {(selectedBooking.employee_name || selectedBooking.employee_id) && (() => {
                    const employee = employees?.find(emp => emp.id === selectedBooking.employee_id);
                    const employeeName = selectedBooking.employee_name || employee?.name || 'Assigned';
                    const employeeColor = employee?.color || '#3b82f6';
                    return (
                      <div>
                        <label className="text-sm font-medium text-gray-600 flex items-center gap-2">
                          <Users className="w-4 h-4" />
                          Team Member
                        </label>
                        <div className="flex items-center gap-2 mt-1">
                          <div 
                            className="w-3 h-3 rounded-full"
                            style={{ backgroundColor: employeeColor }}
                          />
                          <p className="text-gray-900 font-medium">{employeeName}</p>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              </div>

              <div className="bg-amber-50 rounded-xl p-4">
                <div className="flex items-center gap-2 mb-4">
                  <Briefcase className="w-5 h-5 text-amber-600" />
                  <h3 className="font-bold text-gray-900">Service Details</h3>
                </div>
                {selectedBooking.items && selectedBooking.items.length > 0 ? (
                  <div className="space-y-3">
                    {selectedBooking.items.map((item, idx) => (
                      <div key={idx} className="flex justify-between items-start">
                        <div>
                          <p className="font-medium text-gray-900">{item.service_name}</p>
                          <p className="text-sm text-gray-600">
                            Duration: {item.duration} hour{item.duration !== 1 ? 's' : ''}
                          </p>
                        </div>
                        <p className="font-bold text-gray-900">${parseFloat(item.price).toFixed(2)}</p>
                      </div>
                    ))}
                    {(() => {
                      const itemsSubtotal = selectedBooking.items.reduce((sum, it) => sum + (parseFloat(it.price) || 0), 0);
                      // bookings.subtotal is pre-tax but fee-INCLUSIVE, so the fee portion is
                      // backed out to give a service subtotal the rows below actually add up
                      // from. Left in, the fee would sit inside "Subtotal" unlabelled.
                      const storedSubtotal = parseFloat(selectedBooking.subtotal) || itemsSubtotal || 0;
                      const feeLines = Array.isArray(selectedBooking.fees) ? selectedBooking.fees : [];
                      const feeTotal = parseFloat(selectedBooking.fee_total) || 0;
                      const subtotal = Math.max(0, storedSubtotal - feeTotal);
                      const totalAmount = parseFloat(selectedBooking.total_amount) || storedSubtotal;
                      const taxRate = parseFloat(selectedBooking.tax_rate) || 0;
                      const taxAmount = parseFloat(selectedBooking.tax_amount) || (taxRate > 0 ? subtotal * taxRate : (totalAmount > storedSubtotal + 0.005 ? totalAmount - storedSubtotal : 0));
                      const total = (taxAmount > 0 || feeTotal > 0) ? subtotal + feeTotal + taxAmount : totalAmount;
                      return (
                        <div className="pt-3 border-t border-amber-200 space-y-1">
                          {(taxAmount > 0 || feeTotal > 0) && (
                            <>
                              <div className="flex justify-between items-center text-sm">
                                <span className="text-gray-600">Subtotal</span>
                                <span className="text-gray-700">${subtotal.toFixed(2)}</span>
                              </div>
                              {feeLines.map((fee, i) => (
                                <div key={`bfee-${i}`} className="flex justify-between items-center text-sm">
                                  <span className="text-gray-600">{fee.name}</span>
                                  <span className="text-gray-700">${(parseFloat(fee.amount) || 0).toFixed(2)}</span>
                                </div>
                              ))}
                              {/* A booking taken before the fee was itemised still has a
                                  fee_total but no per-fee breakdown to show. */}
                              {feeLines.length === 0 && feeTotal > 0 && (
                                <div className="flex justify-between items-center text-sm">
                                  <span className="text-gray-600">Fees</span>
                                  <span className="text-gray-700">${feeTotal.toFixed(2)}</span>
                                </div>
                              )}
                              {taxAmount > 0 && (
                                <div className="flex justify-between items-center text-sm">
                                  <span className="text-gray-600">Tax{taxRate > 0 ? ` (${(taxRate * 100).toFixed(1)}%)` : ''}</span>
                                  <span className="text-gray-700">${taxAmount.toFixed(2)}</span>
                                </div>
                              )}
                            </>
                          )}
                          <div className="flex justify-between items-center">
                            <span className="font-bold text-gray-900">Total</span>
                            <span className="text-xl font-bold text-gray-900">${total.toFixed(2)}</span>
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                ) : (
                  <p className="text-gray-600">No service details available</p>
                )}
              </div>

              {/* Budgeted hours — manager override used for efficiency tracking */}
              <div className="bg-indigo-50 rounded-xl p-4">
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <Target className="w-5 h-5 text-indigo-600" />
                    <h3 className="font-bold text-gray-900">Budgeted Hours</h3>
                  </div>
                  {!editingBudget ? (
                    <button
                      type="button"
                      onClick={() => {
                        setBudgetHours(selectedBooking.budgeted_hours != null ? String(parseFloat(selectedBooking.budgeted_hours)) : '');
                        setEditingBudget(true);
                      }}
                      className="flex items-center gap-2 px-3 py-2 bg-white hover:bg-gray-100 text-gray-700 rounded-lg transition text-sm font-medium"
                    >
                      <Edit2 className="w-4 h-4" />
                      Edit B.H.
                    </button>
                  ) : (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={handleSaveBudget}
                        disabled={savingBudget}
                        className="flex items-center gap-2 px-3 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg transition text-sm font-medium disabled:opacity-50"
                      >
                        {savingBudget ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingBudget(false)}
                        className="px-3 py-2 bg-white hover:bg-gray-100 text-gray-700 rounded-lg transition text-sm font-medium"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
                {editingBudget ? (
                  <div>
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        min="0"
                        step="0.25"
                        value={budgetHours}
                        onChange={(e) => setBudgetHours(e.target.value)}
                        placeholder={String(defaultHoursFor(selectedBooking))}
                        className="w-32 px-4 py-2 border border-gray-300 rounded-lg focus:outline-none focus:border-indigo-500"
                      />
                      <span className="text-sm text-gray-600">hours</span>
                    </div>
                    <p className="text-xs text-gray-500 mt-2">
                      Leave blank to use the service default ({defaultHoursFor(selectedBooking)} hr).
                    </p>
                  </div>
                ) : (
                  <div className="bg-white rounded-lg p-4 flex items-baseline gap-2">
                    <span className="text-2xl font-bold text-gray-900">{effectiveHoursFor(selectedBooking)}</span>
                    <span className="text-sm text-gray-600">hours</span>
                    <span className="ml-2 text-xs text-gray-400">
                      {selectedBooking.budgeted_hours != null ? 'Manager override' : 'Service default'}
                    </span>
                  </div>
                )}
              </div>

              {/* Customer notes from online booking form */}
              {selectedBooking.customer_notes && (
                <div className="bg-blue-50 rounded-xl p-4">
                  <div className="flex items-center gap-2 mb-3">
                    <FileText className="w-5 h-5 text-blue-600" />
                    <h3 className="font-bold text-gray-900">Note from Customer</h3>
                  </div>
                  <p className="text-gray-800 whitespace-pre-wrap">{selectedBooking.customer_notes}</p>
                </div>
              )}

              <div className="bg-green-50 rounded-xl p-4">
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <FileText className="w-5 h-5 text-green-600" />
                    <h3 className="font-bold text-gray-900">Job Notes</h3>
                  </div>
                  {!editingNotes ? (
                    <button
                      type="button"
                      onClick={() => setEditingNotes(true)}
                      className="flex items-center gap-2 px-3 py-2 bg-white hover:bg-gray-100 text-gray-700 rounded-lg transition text-sm font-medium"
                    >
                      <Edit2 className="w-4 h-4" />
                      Edit Notes
                    </button>
                  ) : (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={handleSaveNotes}
                        className="flex items-center gap-2 px-3 py-2 bg-green-600 hover:bg-green-700 text-white rounded-lg transition text-sm font-medium"
                      >
                        <Save className="w-4 h-4" />
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setBookingNotes(selectedBooking.job_notes || '');
                          setEditingNotes(false);
                        }}
                        className="px-3 py-2 bg-white hover:bg-gray-100 text-gray-700 rounded-lg transition text-sm font-medium"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
                {editingNotes ? (
                  <textarea
                    value={bookingNotes}
                    onChange={(e) => setBookingNotes(e.target.value)}
                    placeholder="Add internal notes about this job..."
                    rows={6}
                    className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:outline-none focus:border-green-500 resize-none"
                  />
                ) : (
                  <div className="bg-white rounded-lg p-4 min-h-[100px]">
                    {selectedBooking.job_notes || bookingNotes ? (
                      <p className="text-gray-900 whitespace-pre-wrap">
                        {selectedBooking.job_notes || bookingNotes}
                      </p>
                    ) : (
                      <p className="text-gray-400 italic">No internal notes added yet</p>
                    )}
                  </div>
                )}
              </div>
              {/* Upsell Recommendations */}
              <div className="bg-purple-50 rounded-xl p-4">
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <TrendingUp className="w-5 h-5 text-purple-600" />
                    <h3 className="font-bold text-gray-900">Upsell Recommendations</h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => fetchBookingUpsells(selectedBooking)}
                    disabled={upsellLoading}
                    className="flex items-center gap-2 px-3 py-2 bg-purple-600 hover:bg-purple-700 text-white rounded-lg transition text-sm font-medium disabled:opacity-50"
                  >
                    {upsellLoading ? (
                      <><Loader2 className="w-4 h-4 animate-spin" /> Generating...</>
                    ) : bookingUpsells && upsellForId === selectedBooking.id ? (
                      <><TrendingUp className="w-4 h-4" /> Regenerate</>
                    ) : (
                      <><Lightbulb className="w-4 h-4" /> Get Upsell Ideas</>
                    )}
                  </button>
                </div>

                {!bookingUpsells && !upsellLoading && (
                  <p className="text-sm text-gray-500 italic">Click "Get Upsell Ideas" to see what to offer this customer based on their booking.</p>
                )}

                {upsellLoading && (
                  <div className="flex items-center gap-3 py-4 text-purple-600">
                    <Loader2 className="w-5 h-5 animate-spin" />
                    <span className="text-sm">Generating upsell scripts for {selectedBooking.items?.[0]?.service_name}...</span>
                  </div>
                )}

                {bookingUpsells && upsellForId === selectedBooking.id && !upsellLoading && (
                  <div className="space-y-3">
                    {bookingUpsells.map((u, i) => (
                      <div key={i} className="bg-white rounded-lg p-4 border border-purple-100">
                        <div className="flex items-start justify-between mb-2">
                          <h4 className="font-semibold text-gray-900">{u.name}</h4>
                          <span className="flex items-center gap-1 text-green-600 font-bold text-sm bg-green-50 px-2 py-1 rounded-full">
                            <DollarSign className="w-3 h-3" />+${u.price}
                          </span>
                        </div>
                        <p className="text-xs text-purple-600 font-medium mb-2">
                          When: {u.timing}
                        </p>
                        <div className="bg-gray-50 rounded-lg p-3">
                          <p className="text-xs text-gray-500 font-semibold mb-1">Say this:</p>
                          <p className="text-sm text-gray-800 italic">"{u.script}"</p>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {showCreateBookingModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto">
            <div className="sticky top-0 bg-white border-b border-gray-200 p-6 flex items-center justify-between">
              <div>
                <h2 className="text-2xl font-bold text-gray-900">
                  {isEditingBooking ? 'Edit Booking' : 'Create New Booking'}
                </h2>
                <p className="text-sm text-gray-600 mt-1">
                  {isEditingBooking ? 'Update booking details' : 'Add a new booking to the calendar'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => closeBookingModal()}
                className="p-2 hover:bg-gray-100 rounded-lg transition"
              >
                <X className="w-6 h-6 text-gray-600" />
              </button>
            </div>

            <div className="p-6 space-y-6">
              {/* Customer / Lead Picker */}
              <div>
                <button
                  type="button"
                  onClick={openCustomerPicker}
                  className="w-full flex items-center justify-center gap-2 py-2 px-4 border-2 border-dashed border-blue-300 rounded-xl text-blue-600 hover:bg-blue-50 transition text-sm font-medium"
                >
                  <Search className="w-4 h-4" />
                  Select from existing Customers or Leads
                </button>

                {showCustomerPicker && (
                  <div className="mt-2 border border-gray-200 rounded-xl bg-white shadow-lg overflow-hidden">
                    {/* Tabs */}
                    <div className="flex border-b border-gray-200">
                      {['customers', 'leads'].map(tab => (
                        <button
                          key={tab}
                          type="button"
                          onClick={() => setCustomerPickerTab(tab)}
                          className={`flex-1 py-2 text-sm font-medium capitalize transition ${
                            customerPickerTab === tab
                              ? 'border-b-2 border-blue-500 text-blue-600 bg-blue-50'
                              : 'text-gray-500 hover:text-gray-700'
                          }`}
                        >
                          {tab}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => { setShowCustomerPicker(false); setCustomerPickerSearch(''); }}
                        className="px-3 text-gray-400 hover:text-gray-600"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>

                    {/* Search */}
                    <div className="p-2 border-b border-gray-100">
                      <input
                        type="text"
                        value={customerPickerSearch}
                        onChange={(e) => setCustomerPickerSearch(e.target.value)}
                        placeholder="Search by name, email, or phone…"
                        className="w-full px-3 py-1.5 text-sm border border-gray-200 rounded-lg focus:outline-none focus:border-blue-400"
                        autoFocus
                      />
                    </div>

                    {/* List */}
                    <div className="max-h-48 overflow-y-auto">
                      {loadingPicker ? (
                        <div className="py-6 text-center text-gray-400 text-sm">Loading…</div>
                      ) : (() => {
                        const list = (customerPickerTab === 'customers' ? existingCustomers : existingLeads)
                          .filter(p => {
                            const q = customerPickerSearch.toLowerCase();
                            return !q || (p.name || '').toLowerCase().includes(q) ||
                              (p.email || '').toLowerCase().includes(q) ||
                              (p.phone || '').includes(q);
                          });
                        if (list.length === 0) return (
                          <div className="py-6 text-center text-gray-400 text-sm">No {customerPickerTab} found</div>
                        );
                        return list.map((p, i) => (
                          <button
                            key={i}
                            type="button"
                            onClick={() => selectFromPicker(p)}
                            className="w-full text-left px-4 py-3 hover:bg-blue-50 transition border-b border-gray-50 last:border-0"
                          >
                            <p className="text-sm font-semibold text-gray-900">{p.name}</p>
                            <p className="text-xs text-gray-400">{[p.email, p.phone].filter(Boolean).join(' · ')}</p>
                          </button>
                        ));
                      })()}
                    </div>
                  </div>
                )}
              </div>

              <div className="bg-blue-50 rounded-xl p-4">
                <h3 className="font-bold text-gray-900 mb-4 flex items-center gap-2">
                  <User className="w-5 h-5 text-blue-600" />
                  Customer Information
                </h3>
                <div className="grid md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      Full Name <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="text"
                      value={newBooking.customerName}
                      onChange={(e) => setNewBooking({ ...newBooking, customerName: e.target.value })}
                      placeholder="John Smith"
                      className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:outline-none focus:border-blue-500"
                      required
                    />
                  </div>
                  {/* Email and phone are both required: the confirmation, reminders and
                      any invoice go to the email, and the crew and SMS pipeline need the
                      phone. The backend rejects a booking without them too. */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      Email <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="email"
                      value={newBooking.customerEmail}
                      onChange={(e) => setNewBooking({ ...newBooking, customerEmail: e.target.value })}
                      placeholder="john@example.com"
                      className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:outline-none focus:border-blue-500"
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      Phone <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="tel"
                      value={newBooking.customerPhone}
                      onChange={(e) => setNewBooking({ ...newBooking, customerPhone: e.target.value })}
                      placeholder="(555) 123-4567"
                      className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:outline-none focus:border-blue-500"
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">Address (optional)</label>
                    <input
                      type="text"
                      value={newBooking.customerAddress}
                      onChange={(e) => setNewBooking({ ...newBooking, customerAddress: e.target.value })}
                      placeholder="123 Main St, City, ST 12345"
                      className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:outline-none focus:border-blue-500"
                    />
                  </div>
                </div>
              </div>

              {!isEditingBooking && !isStaffUser(user) && (
                <div className="bg-purple-50 rounded-xl p-4">
                  <h3 className="font-bold text-gray-900 mb-1 flex items-center gap-2">
                    <span className="text-purple-600">★</span>
                    Repeat
                  </h3>
                  <p className="text-xs text-gray-600 mb-3">Put a customer on a recurring plan — every visit goes on the schedule automatically, on the same weekday.</p>
                  <div className="grid md:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-gray-600 mb-1">Plan</label>
                      <select
                        value={repeat.frequency}
                        onChange={(e) => setRepeat({ ...repeat, frequency: e.target.value })}
                        className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:outline-none focus:border-purple-500"
                      >
                        <option value="none">One-time booking (does not repeat)</option>
                        {servicePlans.length > 0 && (
                          <optgroup label="Recurring plans (billed through Square)">
                            {servicePlans.map(p => (
                              <option key={p.id} value={`plan:${p.id}`}>
                                {p.name} — ${p.price.toFixed(2)}/{p.billing_period} · {p.frequency_label}
                              </option>
                            ))}
                          </optgroup>
                        )}
                        <optgroup label="Schedule only (no billing)">
                          <option value="monthly">Monthly</option>
                          <option value="bimonthly">Bi-monthly (twice a month)</option>
                          <option value="biweekly">Bi-weekly (every 2 weeks)</option>
                          <option value="weekly">Weekly</option>
                          <option value="quarterly">Quarterly</option>
                          <option value="yearly">Yearly</option>
                        </optgroup>
                      </select>
                    </div>
                    {repeat.frequency !== 'none' && (
                      <div>
                        <label className="block text-xs text-gray-600 mb-1">Stop after (optional)</label>
                        <input
                          type="date"
                          value={repeat.endDate}
                          min={newBooking.bookingDate || undefined}
                          onChange={(e) => setRepeat({ ...repeat, endDate: e.target.value })}
                          className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:outline-none focus:border-purple-500"
                        />
                      </div>
                    )}
                  </div>
                  {servicePlans.length === 0 && (
                    <p className="text-xs text-gray-500 mt-2">To bill a monthly charge, create a plan first under Services → Recurring Plans.</p>
                  )}
                  {repeatPlan && (
                    <div className="mt-3 text-sm bg-white border border-purple-200 rounded-lg p-3 space-y-1">
                      <p className="font-semibold text-gray-900">{repeatPlan.name}: ${repeatPlan.price.toFixed(2)} per {repeatPlan.billing_period}</p>
                      <p className="text-gray-600 text-xs">
                        Each visit: {[...(repeatPlan.services?.mains || []), ...(repeatPlan.services?.addons || [])].map(l => services.find(s => s.id == l.id)?.name).filter(Boolean).join(' + ')}.
                        Services and price come from the plan.
                      </p>
                      <p className="text-gray-600 text-xs">
                        We'll email {newBooking.customerEmail || 'the customer'} a link to save a card. It's charged ${repeatPlan.price.toFixed(2)} once per {repeatPlan.billing_period} starting on the first visit date — visits never create their own invoices.
                      </p>
                      {!newBooking.customerEmail && <p className="text-xs text-red-600">Add the customer's email above so the card link can be sent.</p>}
                    </div>
                  )}
                  {repeat.frequency !== 'none' && !newBooking.customerAddress?.trim() && (
                    <p className="text-xs text-amber-700 mt-2">Add the customer's address above so this plan shows up on the Recurring map.</p>
                  )}
                </div>
              )}

              {!repeatPlan && (
              <div className="bg-green-50 rounded-xl p-4">
                <h3 className="font-bold text-gray-900 mb-4 flex items-center gap-2">
                  <Calendar className="w-5 h-5 text-green-600" />
                  Services
                </h3>
                {/* One renderer for both buckets: each line is a card with editable
                    price + Reset. Both tabs share this component so the price-edit UX
                    matches between mains and add-ons. */}
                {(() => {
                  const renderServiceLineCard = (line, bucketKey, idx) => {
                    const svc = services.find(s => s.id == line.id);
                    const listed = svc ? parseFloat(svc.price) : 0;
                    const current = parseFloat(line.price || '0');
                    const isCustom = line.priceTouched && Number.isFinite(current) && Math.abs(current - listed) > 0.001;
                    const updateLine = (patch) => {
                      const next = [...newBooking[bucketKey]];
                      next[idx] = { ...next[idx], ...patch };
                      setNewBooking({ ...newBooking, [bucketKey]: next });
                    };
                    const removeLine = () => {
                      setNewBooking({
                        ...newBooking,
                        [bucketKey]: newBooking[bucketKey].filter((_, i) => i !== idx),
                      });
                    };
                    return (
                      <div key={`${bucketKey}-${idx}-${line.id}`} className="bg-white rounded-lg p-4 border border-green-200">
                        <div className="flex items-start gap-3">
                          <div className="flex-shrink-0 w-10 h-10 bg-green-100 rounded-full flex items-center justify-center">
                            <Calendar className="w-5 h-5 text-green-700" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex-1 min-w-0">
                                <input
                                  type="text"
                                  value={line.name}
                                  onChange={(e) => updateLine({ name: e.target.value })}
                                  placeholder={svc?.name || 'Service name'}
                                  maxLength={255}
                                  aria-label="Service name for this booking"
                                  className="w-full font-semibold text-gray-900 mb-1 px-2 py-1 border border-gray-300 rounded focus:ring-2 focus:ring-green-500 focus:border-transparent"
                                />
                                <div className="text-sm text-gray-600 mb-3">Duration: {svc?.duration_hours || 0}h</div>
                              </div>
                              <button
                                type="button"
                                onClick={removeLine}
                                className="text-red-600 hover:text-red-700 p-1"
                                title="Remove this service"
                              >
                                <X className="w-4 h-4" />
                              </button>
                            </div>
                            <label className="block text-xs font-medium text-gray-700 mb-1">
                              Price for this booking
                            </label>
                            <div className="flex items-center gap-2">
                              <div className="flex-1 flex items-center bg-gray-50 border border-gray-300 rounded-lg px-3 py-2 focus-within:border-green-500">
                                <span className="text-base font-semibold text-gray-500 mr-1">$</span>
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  value={line.price}
                                  onChange={(e) => {
                                    // Digits + a single decimal, max 2 decimals.
                                    const cleaned = e.target.value.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1');
                                    const parts = cleaned.split('.');
                                    const limited = parts.length === 2 ? `${parts[0]}.${parts[1].slice(0, 2)}` : cleaned;
                                    updateLine({ price: limited, priceTouched: true });
                                  }}
                                  placeholder="0.00"
                                  className="flex-1 bg-transparent outline-none text-base font-semibold text-gray-900"
                                />
                              </div>
                              {isCustom && (
                                <button
                                  type="button"
                                  onClick={() => updateLine({ price: listed.toFixed(2), priceTouched: false })}
                                  className="px-3 py-2 text-xs font-semibold text-green-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50"
                                  title="Reset to the service's listed price"
                                >
                                  Reset
                                </button>
                              )}
                            </div>
                            <p className="mt-1.5 text-xs text-gray-500">
                              Listed at ${listed.toFixed(2)}. Edit for one-off adjustments — the service price itself isn't affected.
                            </p>

                            {/* Per-line description. This is the text that shows on the
                                invoice line, so it's worth being specific here. */}
                            {(() => {
                              const presets = presetsForService(line.id);
                              return (
                                <div className="mt-3 pt-3 border-t border-gray-100">
                                  <div className="flex items-center justify-between gap-2 mb-1">
                                    <label className="block text-xs font-medium text-gray-700">
                                      Description for the invoice
                                    </label>
                                    {presets.length > 0 && (
                                      <select
                                        value=""
                                        onChange={(e) => {
                                          const preset = presets.find(p => String(p.id) === e.target.value);
                                          if (preset) updateLine({ description: preset.body, descriptionTouched: true });
                                        }}
                                        className="text-xs border border-gray-300 rounded-md px-2 py-1 bg-white text-gray-700 focus:outline-none focus:border-green-500 max-w-[55%]"
                                        title="Insert a saved description"
                                      >
                                        <option value="">Use a saved description…</option>
                                        {presets.map(p => (
                                          <option key={p.id} value={p.id}>
                                            {p.label}{p.service_id === null ? ' (any service)' : ''}
                                          </option>
                                        ))}
                                      </select>
                                    )}
                                  </div>
                                  <textarea
                                    value={line.description || ''}
                                    onChange={(e) => updateLine({ description: e.target.value, descriptionTouched: true })}
                                    rows={2}
                                    maxLength={1000}
                                    placeholder="What's actually being done — e.g. Interior + exterior detail, clay bar, sealant"
                                    className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:border-green-500 resize-y"
                                  />
                                  <p className="mt-1 text-xs text-gray-500">
                                    Appears as this line's description on the invoice. Leave blank to show just the service name.
                                  </p>
                                </div>
                              );
                            })()}
                          </div>
                        </div>
                      </div>
                    );
                  };

                  // Every service stays pickable even after being added — a customer can
                  // need the same service twice (e.g. two vehicles getting the same detail),
                  // and each pick becomes its own line card (keyed by index, not service id),
                  // so duplicates are safe both here and on the backend.
                  const availableServices = services || [];

                  // "Add a service" dropdown — appears in both tabs, writes to the right bucket.
                  const renderAddPicker = (bucketKey, label) => {
                    if (availableServices.length === 0) return null;
                    return (
                      <select
                        value=""
                        onChange={(e) => {
                          const id = Number(e.target.value);
                          if (!id) return;
                          setNewBooking({
                            ...newBooking,
                            [bucketKey]: [...newBooking[bucketKey], buildServiceLine(id)],
                          });
                        }}
                        className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:outline-none focus:border-green-500 mb-4"
                      >
                        <option value="">{label}</option>
                        {availableServices.map(service => (
                          <option key={service.id} value={service.id}>
                            {service.name} - ${service.price} ({service.duration_hours}h)
                          </option>
                        ))}
                      </select>
                    );
                  };

                  return (
                    <>
                      <div className="flex gap-2 mb-4 border-b border-gray-300">
                        <button
                          type="button"
                          onClick={() => setServiceTab('main')}
                          className={`px-4 py-2 font-medium text-sm transition-colors relative ${
                            serviceTab === 'main'
                              ? 'text-green-700 border-b-2 border-green-700'
                              : 'text-gray-600 hover:text-gray-900'
                          }`}
                        >
                          Main Services
                          {newBooking.mainServices.length > 0 && (
                            <span className="ml-2 inline-flex items-center justify-center w-5 h-5 text-xs font-bold text-white bg-green-600 rounded-full">
                              {newBooking.mainServices.length}
                            </span>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => setServiceTab('additional')}
                          className={`px-4 py-2 font-medium text-sm transition-colors relative ${
                            serviceTab === 'additional'
                              ? 'text-green-700 border-b-2 border-green-700'
                              : 'text-gray-600 hover:text-gray-900'
                          }`}
                        >
                          Additional Services
                          {newBooking.additionalServices.length > 0 && (
                            <span className="ml-2 inline-flex items-center justify-center w-5 h-5 text-xs font-bold text-white bg-green-600 rounded-full">
                              {newBooking.additionalServices.length}
                            </span>
                          )}
                        </button>
                      </div>

                      {serviceTab === 'main' && (
                        <div>
                          <label className="block text-sm font-medium text-gray-700 mb-2">
                            Main Services <span className="text-red-500">*</span>
                          </label>
                          {renderAddPicker(
                            'mainServices',
                            newBooking.mainServices.length === 0 ? 'Select a main service' : 'Add another main service'
                          )}
                          <div className="space-y-3">
                            {newBooking.mainServices.map((line, idx) =>
                              renderServiceLineCard(line, 'mainServices', idx)
                            )}
                          </div>
                          {newBooking.mainServices.length === 0 && (
                            <p className="text-sm text-gray-500 italic">Pick at least one main service.</p>
                          )}
                        </div>
                      )}

                      {serviceTab === 'additional' && (
                        <div>
                          <label className="block text-sm font-medium text-gray-700 mb-2">
                            Additional Services (Optional)
                          </label>
                          {newBooking.mainServices.length === 0 ? (
                            <p className="text-sm text-gray-500 italic">Select a main service first.</p>
                          ) : (
                            <>
                              {renderAddPicker('additionalServices', 'Add an additional service')}
                              <div className="space-y-3">
                                {newBooking.additionalServices.map((line, idx) =>
                                  renderServiceLineCard(line, 'additionalServices', idx)
                                )}
                              </div>
                              {availableServices.length === 0 && newBooking.additionalServices.length === 0 && (
                                <p className="text-sm text-gray-500 italic">No other services available.</p>
                              )}
                            </>
                          )}
                        </div>
                      )}
                    </>
                  );
                })()}

                {newBooking.mainServices.length > 0 && (() => {
                  const allLines = [...newBooking.mainServices, ...newBooking.additionalServices];
                  const totalDuration = allLines.reduce((sum, line) => {
                    const svc = services.find(s => s.id == line.id);
                    return sum + (parseFloat(svc?.duration_hours) || 0);
                  }, 0);
                  // Subtotal uses the user-typed per-line prices, not the catalog price, so
                  // the displayed total matches what the backend will charge.
                  const subtotal = allLines.reduce((sum, line) => {
                    const parsed = parseFloat(line.price);
                    return sum + (Number.isFinite(parsed) ? parsed : 0);
                  }, 0);
                  const taxRate = parseFloat(user?.default_tax_rate) || 0;
                  // Standing fees are charged on staff-created bookings, so they belong in
                  // the quoted total. Fees marked "No Tax" stay out of the tax base, which
                  // is the same rule the backend and every processor apply.
                  const feeLines = computeFeeLines(feeCatalog, subtotal);
                  const feeTotal = feeLines.reduce((sum, f) => sum + f.amount, 0);
                  const taxableBase = subtotal + feeLines
                    .filter(f => f.taxable)
                    .reduce((sum, f) => sum + f.amount, 0);
                  const taxAmount = taxableBase * taxRate;
                  const total = subtotal + feeTotal + taxAmount;
                  return (
                    <div className="mt-4 bg-green-100 rounded-lg p-3">
                      <div className="flex justify-between items-center text-sm mb-2">
                        <span className="font-medium text-gray-700">Total Services:</span>
                        <span className="font-bold text-gray-900">{allLines.length}</span>
                      </div>
                      <div className="flex justify-between items-center text-sm mb-2">
                        <span className="font-medium text-gray-700">Total Duration:</span>
                        <span className="font-bold text-gray-900">{totalDuration.toFixed(1)}h</span>
                      </div>
                      <div className="pt-2 border-t border-green-200 space-y-1">
                        <div className="flex justify-between items-center text-sm">
                          <span className="text-gray-500">Subtotal:</span>
                          <span className="text-gray-700">${subtotal.toFixed(2)}</span>
                        </div>
                        {/* Each fee on its own line — a charge folded into the subtotal is
                            one the customer can't account for when they see the invoice. */}
                        {feeLines.map((fee, i) => (
                          <div key={`fee-${i}`} className="flex justify-between items-center text-sm">
                            <span className="text-gray-500">{fee.name}:</span>
                            <span className="text-gray-700">${fee.amount.toFixed(2)}</span>
                          </div>
                        ))}
                        {taxRate > 0 && (
                          <div className="flex justify-between items-center text-sm">
                            <span className="text-gray-500">Tax ({(taxRate * 100).toFixed(1)}%):</span>
                            <span className="text-gray-700">${taxAmount.toFixed(2)}</span>
                          </div>
                        )}
                        <div className="flex justify-between items-center text-sm">
                          <span className="font-bold text-gray-700">Total:</span>
                          <span className="font-bold text-green-700 text-lg">${total.toFixed(2)}</span>
                        </div>
                      </div>
                    </div>
                  );
                })()}
              </div>
              )}

              <div className="bg-green-50 rounded-xl p-4">
                <h3 className="font-bold text-gray-900 mb-4 flex items-center gap-2">
                  <Clock className="w-5 h-5 text-green-600" />
                  Schedule
                </h3>
                <div className="grid md:grid-cols-2 gap-4">
                  <div className="md:col-span-2">
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      Assign Team Member or Group (optional)
                    </label>
                    <div className="grid md:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs text-gray-600 mb-1">Individual Team Member</label>
                        <select
                          value={newBooking.employeeId}
                          onChange={(e) => setNewBooking({ ...newBooking, employeeId: e.target.value, groupId: '' })}
                          disabled={!!newBooking.groupId}
                          className={`w-full px-4 py-2 border border-gray-300 rounded-lg focus:outline-none focus:border-green-500 ${
                            newBooking.groupId ? 'bg-gray-100 cursor-not-allowed' : ''
                          }`}
                        >
                          <option value="">Select team member</option>
                          {employees.map(employee => (
                            <option key={employee.id} value={employee.id}>{employee.name}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs text-gray-600 mb-1">Or Assign to Group</label>
                        <select
                          value={newBooking.groupId}
                          onChange={(e) => setNewBooking({ ...newBooking, groupId: e.target.value, employeeId: '' })}
                          disabled={!!newBooking.employeeId}
                          className={`w-full px-4 py-2 border border-gray-300 rounded-lg focus:outline-none focus:border-green-500 ${
                            newBooking.employeeId ? 'bg-gray-100 cursor-not-allowed' : ''
                          }`}
                        >
                          <option value="">Select group</option>
                          {groups.map(group => (
                            <option key={group.id} value={group.id}>
                              {group.name} ({group.employee_ids?.length || 0} members)
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                    {!newBooking.employeeId && !newBooking.groupId && (
                      <p className="text-xs text-gray-500 mt-1">Leave empty to auto-assign an available team member</p>
                    )}
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      Date <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="date"
                      value={newBooking.bookingDate}
                      onChange={(e) => setNewBooking({ ...newBooking, bookingDate: e.target.value })}
                      className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:outline-none focus:border-green-500"
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      Start Time <span className="text-red-500">*</span>
                    </label>
                    <select
                      value={newBooking.startTime}
                      onChange={(e) => setNewBooking({ ...newBooking, startTime: e.target.value })}
                      className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:outline-none focus:border-green-500"
                      required
                    >
                      <option value="">Select time</option>
                      {(() => {
                        const times = [];
                        for (let hour = 6; hour <= 22; hour++) {
                          for (let minute = 0; minute < 60; minute += 15) {
                            const timeValue = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
                            const period = hour >= 12 ? 'PM' : 'AM';
                            const displayHour = hour > 12 ? hour - 12 : hour === 0 ? 12 : hour;
                            const displayTime = `${displayHour}:${String(minute).padStart(2, '0')} ${period}`;
                            times.push(<option key={timeValue} value={timeValue}>{displayTime}</option>);
                          }
                        }
                        return times;
                      })()}
                    </select>
                  </div>
                </div>
              </div>

              <div className="bg-amber-50 rounded-xl p-4">
                <h3 className="font-bold text-gray-900 mb-4 flex items-center gap-2">
                  <FileText className="w-5 h-5 text-amber-600" />
                  Internal Notes (optional)
                </h3>
                <p className="text-xs text-gray-600 mb-2 -mt-2">Only visible to you and your team — never included in customer emails.</p>
                <textarea
                  value={newBooking.notes}
                  onChange={(e) => setNewBooking({ ...newBooking, notes: e.target.value })}
                  placeholder="Add internal notes about this booking..."
                  rows={4}
                  className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:outline-none focus:border-amber-500 resize-none"
                />
              </div>

              {!isEditingBooking && (
                <div className="bg-indigo-50 rounded-xl p-4">
                  <h3 className="font-bold text-gray-900 mb-1 flex items-center gap-2">
                    <Target className="w-5 h-5 text-indigo-600" />
                    How did they find you? (optional)
                  </h3>
                  <p className="text-xs text-gray-600 mb-3">For ROI tracking on manual bookings — e.g. Google, Instagram, Referral</p>
                  <input
                    type="text"
                    value={newBooking.referralSource}
                    onChange={(e) => setNewBooking({ ...newBooking, referralSource: e.target.value })}
                    placeholder="Google, Instagram, Word of mouth..."
                    className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:outline-none focus:border-indigo-500"
                  />
                </div>
              )}

              {isEditingBooking && (
                <label className="flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={sendUpdateEmail}
                    onChange={e => setSendUpdateEmail(e.target.checked)}
                    className="w-4 h-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                  />
                  <span className="text-sm text-gray-700">Send booking updated email to customer</span>
                </label>
              )}

              <div className="flex gap-3 pt-4 border-t border-gray-200">
                <button
                  type="button"
                  onClick={() => closeBookingModal()}
                  className="flex-1 px-6 py-3 border-2 border-gray-300 text-gray-700 rounded-lg font-semibold hover:bg-gray-50 transition"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleCreateBooking}
                  disabled={creatingBooking}
                  className="flex-1 px-6 py-3 bg-gradient-to-r from-blue-600 to-amber-600 text-white rounded-lg font-semibold hover:shadow-lg transition disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {creatingBooking ? 'Saving...' : isEditingBooking ? 'Save Changes' : repeatPlan ? 'Create Plan & Send Card Link' : repeat.frequency !== 'none' ? 'Create Recurring Booking' : 'Create Booking'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {toast.show && (
        <div className="fixed top-4 right-4 z-[60] animate-slide-in">
          <div className={`rounded-lg shadow-lg px-6 py-4 flex items-center gap-3 min-w-[300px] ${
            toast.type === 'success' ? 'bg-green-600 text-white' : 'bg-red-600 text-white'
          }`}>
            {toast.type === 'success' ? (
              <svg className="w-5 h-5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
              </svg>
            ) : (
              <svg className="w-5 h-5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            )}
            <span className="font-medium">{toast.message}</span>
          </div>
        </div>
      )}
    </div>
  );
}
