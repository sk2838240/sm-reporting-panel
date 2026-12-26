import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { Download, TrendingUp, Target, CalendarRange, Activity, Sparkles, ChevronDown, Building2, Crosshair, CheckSquare, MessageSquarePlus, Images } from 'lucide-react';
import { get } from '../lib/api';
import { useAuth } from '../contexts/AuthContext';
import { FullLoader, EmptyState, useToast, BackButton, Badge, SegmentedControl, InlineEmpty } from '../components/ui';
import { TrendChart, ComparisonBars } from '../components/charts';
import { KeywordRankingTable } from '../components/KeywordRanking';
import { KeywordStatusView } from '../components/KeywordStatus';
import { MetricInfo } from '../components/MetricInfo';
import { serviceIcon } from '../lib/service-icons';
import { SERVICE_META, SERVICE_ORDER, NOTE_SECTIONS } from '../lib/constants';
import { MONTHS, fmtNum, fmtRaw, fmtPct, shortPeriod, formatDate, parseLocalDate } from '../lib/format';
import { getValue, momDelta, yoyDelta, trailingAvg, vsTarget, compare, rangeAggregate } from '../lib/comparisons';

const MODES = [
  { key: 'mom', label: 'MoM', icon: TrendingUp },
  { key: 'yoy', label: 'YoY', icon: Activity },
  { key: 'trailing3', label: '3-mo avg', icon: Activity },
  { key: 'trailing6', label: '6-mo avg', icon: Activity },
  { key: 'target', label: 'vs Target', icon: Target },
  { key: 'custom', label: 'Custom range', icon: CalendarRange },
];

export default function ClientDashboard() {
  const { clientId: paramClientId } = useParams();
  const { profile, client: meClient } = useAuth();
  const { push } = useToast();
  // Self-fetch identifier. Admin previews pass the client's slug as the URL
  // param; a signed-in client uses the slug from their own /api/me row. The
  // clients-single endpoint resolves by slug only — numeric primary keys are
  // internal to API bodies, never URLs.
  const clientId = paramClientId || meClient?.slug;
  const role = profile?.role;
  const [client, setClient] = useState(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const service = searchParams.get('service') || 'orm';
  // Compare is hideable per client (clients.compare_visible). When hidden the
  // mode selector is removed and we pin to MoM, so delta pills and comparison
  // bars still render — the client sees month-over-month movement, just without
  // the ability to switch modes.
  const compareVisible = client ? client.compare_visible !== false : true;
  const modeParam = searchParams.get('mode') || 'mom';
  const reportIdFromUrl = searchParams.get('report');
  const [reports, setReports] = useState([]);
  const [targets, setTargets] = useState([]);
  const [annotations, setAnnotations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [custom, setCustom] = useState({ aStart: '', aEnd: '', bStart: '', bEnd: '' });
  const [selectedReportId, setSelectedReportId] = useState(null);
  // Set when the server reports this client account has been archived, so the
  // page can explain why instead of showing a generic failure toast.
  const [archivedBlocked, setArchivedBlocked] = useState(false);

  // Latest-request-wins guard, same rationale as ClientDetail: fast service
  // switches fire overlapping loads, and a slow earlier one resolving last
  // would leave the WRONG service's reports on screen until a reload.
  const loadSeq = useRef(0);
  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    if (!clientId) { setLoading(false); return; }
    setLoading(true);
    try {
      // `clientId` is the URL param (an admin preview) or the signed-in
      // client's own slug from /api/me. The server resolves the slug and
      // returns the row, whose numeric `id` is what every subsequent API
      // call must use.
      const c = await get(`/api/clients?single=1&id=${encodeURIComponent(clientId)}`);
      if (loadSeq.current !== seq) return;
      setClient(c);
      // An empty array is truthy, so `|| SERVICE_ORDER` did not catch it and
      // svcList[0] was undefined — SERVICE_META['undefined'] is undefined and
      // the render below threw on meta.accent, blanking the whole page.
      const svcList = Array.isArray(c.services) && c.services.length ? c.services : SERVICE_ORDER;
      if (!c.services?.length) { setLoading(false); return; }
      if (!svcList.includes(service)) {
        setSearchParams(prev => { const n = new URLSearchParams(prev); n.set('service', svcList[0]); return n; }, { replace: true });
        setLoading(false); return;
      }
      // allSettled, matching ClientDetail: one failed fetch (targets,
      // annotations) must not blank the reports that did load.
      const [repRes, tgtRes, annRes] = await Promise.allSettled([
        get(`/api/reports?clientId=${c.id}&service=${service}`),
        get(`/api/targets?clientId=${c.id}&service=${service}`),
        get(`/api/annotations?clientId=${c.id}&service=${service}`),
      ]);
      if (loadSeq.current !== seq) return;
      // Clients only see published reports. Admins (super_admin, team_admin) see all reports including drafts.
      const isAdmin = role === 'super_admin' || role === 'team_admin';
      const pub = repRes.status === 'fulfilled'
        ? (repRes.value || []).filter((x) => isAdmin ? true : x.status === 'published')
        : [];
      setReports(pub);
      setTargets(tgtRes.status === 'fulfilled' ? (tgtRes.value || []) : []);
      setAnnotations(annRes.status === 'fulfilled' ? (annRes.value || []) : []);
      if (repRes.status !== 'fulfilled') push(`Could not load reports: ${repRes.reason?.message || repRes.reason}`, 'error');
      if (tgtRes.status !== 'fulfilled') push(`Could not load targets: ${tgtRes.reason?.message || tgtRes.reason}`, 'error');
      if (annRes.status !== 'fulfilled') push(`Could not load annotations: ${annRes.reason?.message || annRes.reason}`, 'error');
      // Use the report ID from the URL if present and valid, otherwise default to latest
      const urlReportId = reportIdFromUrl ? Number(reportIdFromUrl) : null;
      const isValidReport = urlReportId && pub.some(r => r.id === urlReportId);
      setSelectedReportId(isValidReport ? urlReportId : (pub.length ? pub[pub.length - 1].id : null));
    } catch (e) {
      if (loadSeq.current !== seq) return;
      // The server answers an archived client account with a specific code
      // (clients.js single path); anything else is a genuine failure.
      if (e.body?.code === 'client_archived') setArchivedBlocked(true);
      else push(e.message, 'error');
    }
    if (loadSeq.current === seq) setLoading(false);
  }, [clientId, service, setSearchParams, reportIdFromUrl, role, push]);

  useEffect(() => { load(); }, [load]);

  const meta = SERVICE_META[service];
  const series = useMemo(() => [...reports].sort((a, b) => new Date(a.period_start) - new Date(b.period_start)), [reports]);
  const latest = series.length ? series[series.length - 1] : null;
  const selectedReport = series.find(r => r.id === selectedReportId) || latest;
  const selectedIndex = selectedReport ? series.indexOf(selectedReport) : -1;
  const prev = selectedIndex > 0 ? series[selectedIndex - 1] : null;

  // Targets can be hidden from the client by the agency. When hidden, drop the
  // "vs Target" comparison mode and the target overlay on the charts.
  // Declared before `mode` is consumed by customSets below, and tolerant of a
  // null client so the early returns further down still work.
  const targetsVisible = client ? client.targets_visible !== false : true;
  const visibleTargets = targetsVisible ? targets : [];
  const modes = targetsVisible ? MODES : MODES.filter((m) => m.key !== 'target');

  // Renormalise the active mode against BOTH permissions. Previously only
  // compare_visible was handled, so a client arriving on a shared or bookmarked
  // ?mode=target URL after the agency hid targets got a page where every metric
  // card read "No target set" and NO button in the selector was highlighted.
  const mode = !compareVisible ? 'mom'
    : (modes.some((m) => m.key === modeParam) ? modeParam : 'mom');

  const customSets = useMemo(() => {
    if (mode !== 'custom') return null;
    const inRange = (r, s, e) => (!s || new Date(r.period_start) >= new Date(s)) && (!e || new Date(r.period_start) <= new Date(e));
    const a = series.filter((r) => inRange(r, custom.aStart, custom.aEnd));
    const b = series.filter((r) => inRange(r, custom.bStart, custom.bEnd));
    return { a, b };
  }, [mode, custom, series]);

  if (loading) return <FullLoader label='Loading dashboard...' />;
  if (archivedBlocked) return <EmptyState icon={Building2} title='Account inactive' message='Your agency has archived this client account, so the reporting dashboard is no longer available. Contact your agency to restore access.' />;
  if (!client) return <EmptyState icon={Building2} title='No client linked' message='Your account is not linked to a client yet. Contact your agency.' />;
  // A non-array `services` (legacy or hand-edited row) would pass the old
  // optional-chain check — a non-empty string has a truthy .length — and then
  // throw on the .map() below, locking the client out of their own dashboard.
  const services = Array.isArray(client.services) ? client.services : [];
  if (!services.length) return <EmptyState icon={Building2} title='No services enabled' message='Your agency has not enabled any reporting services for you yet. Contact them to get set up.' />;
  const vis = selectedReport?.lists?._section_visibility || {};
  const sectionOrder = selectedReport?.lists?._section_order || [];
  const show = (k) => vis[k] !== false;
  const getOrder = (id) => { const idx = sectionOrder.indexOf(id); return idx === -1 ? 999 : idx; };

  // Objectives live in their own column.
  const objectives = Array.isArray(client.objectives) ? client.objectives : [];

  // For platform services (Social) metrics are nested by platform, so
  // Object.keys(metrics) is the platform list — treating those as custom metric
  // names rendered three empty cards labelled Instagram / Facebook / LinkedIn,
  // each reading "No numeric data yet". Custom metrics for those services live
  // inside each platform bucket, so collect them per platform instead.
  const customMetricKeys = selectedReport
    ? (meta.hasPlatforms
        ? [...new Set((meta.platforms || []).flatMap((p) => Object.keys(selectedReport.metrics?.[p.key] || {})).filter((k) => !meta.coreMetrics.some((m) => m.key === k)))]
        : Object.keys(selectedReport.metrics || {}).filter((k) => !meta.coreMetrics.some((m) => m.key === k)))
    : [];

  // Metric cards render ONLY for figures actually entered for the selected
  // report. An unfilled metric used to show an empty "—" card (the reported
  // "0 metrics" boxes — e.g. a custom "GMB Posting" row saved without a
  // value), and a whole section used to render even when nothing was filled.
  // getValue returns null for '', null, undefined and non-numerics, so an
  // entered 0 still counts as data and keeps its card.
  const visibleCorePlatforms = meta.hasPlatforms
    ? meta.platforms.map((p) => ({ platform: p, metrics: meta.coreMetrics.filter((m) => getValue(selectedReport, m.key, p.key) !== null) })).filter((b) => b.metrics.length > 0)
    : [];
  const visibleCoreFlat = meta.hasPlatforms ? [] : meta.coreMetrics.filter((m) => getValue(selectedReport, m.key, null) !== null);
  const coreHasCards = meta.hasPlatforms ? visibleCorePlatforms.length > 0 : visibleCoreFlat.length > 0;

  // Custom ("Additional") metrics: same rule, applied to the non-core keys
  // collected above. For platform services the check runs per platform bucket.
  const visibleCustomPlatforms = meta.hasPlatforms
    ? (meta.platforms || []).map((p) => ({ platform: p, keys: customMetricKeys.filter((k) => getValue(selectedReport, k, p.key) !== null) })).filter((b) => b.keys.length > 0)
    : [];
  const visibleCustomFlat = meta.hasPlatforms ? [] : customMetricKeys.filter((k) => getValue(selectedReport, k, null) !== null);
  const customHasCards = meta.hasPlatforms ? visibleCustomPlatforms.length > 0 : visibleCustomFlat.length > 0;

  // GA metrics rows with a name AND an entered figure. A named row with an
  // empty value used to render an empty "—" card inside the GA section.
  const gaRows = (selectedReport?.lists?.ga_metrics || []).filter((m) => m.name && m.value !== '' && m.value !== null && m.value !== undefined && !isNaN(Number(m.value)));

  // Free-form sections (agency-authored heading + bullet points). Empty ones
  // are dropped so a blank section never renders on the client dashboard.
  const notes = NOTE_SECTIONS.map((s) => ({
    id: s.id,
    title: selectedReport?.lists?.[s.titleKey] || s.fallback,
    points: (selectedReport?.lists?.[s.pointsKey] || []).filter((p) => p && String(p).trim()),
  }));

  return (
    <div>
      {/* Only shown when an admin is previewing a specific client's dashboard.
          For a client this route IS their home, so there is nothing to go back to. */}
      {paramClientId && <BackButton to={`/app/clients/${paramClientId}`} className='mb-4 no-print' />}

      <div className='flex flex-wrap items-center justify-between gap-3 mb-6 no-print'>
        <div className='flex items-center gap-3'>
          {/* Logo tile, matching ClientDetail's exactly — same size, same sunken
              background, same border, no shadow. The bulk card migration gave it
              `shadow-sm`, which draws a halo around a small image. */}
          <div className='h-12 w-12 rounded-2xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center overflow-hidden text-slate-400'>{client.logo_url ? <img src={client.logo_url} alt='' className='h-full w-full object-cover' /> : <Building2 className='w-6 h-6' />}</div>
          <div>
            <h1 className='text-xl font-bold text-slate-900 dark:text-slate-100'>{client.company_name}</h1>
            <p className='text-sm text-slate-500 dark:text-slate-400'>Your reporting dashboard</p>
          </div>
        </div>
        {/* Relabelled: this calls window.print(). There is no PDF generator in
            the app, so "Download PDF" sent users to a print dialog they then
            had to find "Save as PDF" in themselves. */}
        <button onClick={() => window.print()} title='Opens the browser print dialog — choose "Save as PDF" as the destination'
          className='inline-flex items-center gap-2 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3.5 py-2 text-sm font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700'>
          <Download className='w-4 h-4' /> Print / Save as PDF
        </button>
      </div>

      <div className='hidden print:block mb-4'>
        <h1 className='text-2xl font-bold'>{client.company_name} — {meta.label} Report</h1>
        <p className='text-slate-500'>Generated {formatDate(new Date().toISOString())}</p>
      </div>

      {/* Objectives box — above service tabs */}
      {objectives.length > 0 && (
        <div className='card-surface p-5 mb-6'>
          <h3 className='text-[15px] font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2 mb-3'><Crosshair className='w-4 h-4' style={{ color: meta.accent }} /> Objectives</h3>
          <ul className='space-y-2'>
            {objectives.filter(o => o && o.trim()).map((obj, i) => (
              <li key={i} className='flex items-start gap-2 text-sm text-slate-700 dark:text-slate-300'>
                <span className='mt-1.5 w-1.5 h-1.5 rounded-full shrink-0' style={{ background: meta.accent }} />
                {obj}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Service tabs */}
      {/* Service tabs. This and the identical strip in ClientDetail were a
          verbatim ~300-character copy-paste; both now use <SegmentedControl>.
          Passing accentText also fixes the white-on-amber (Social) and
          white-on-pink (Instagram) contrast failures, since those accents fall
          below 4.5:1 with white text. */}
      <SegmentedControl
        className='mb-5 pb-1 no-print'
        ariaLabel='Reporting service'
        value={service}
        onChange={(s) => setSearchParams((prev) => { const n = new URLSearchParams(prev); n.set('service', s); return n; })}
        options={services.map((s) => ({
          key: s,
          label: SERVICE_META[s].label,
          accent: SERVICE_META[s].accent,
          accentText: SERVICE_META[s].accentText,
          icon: serviceIcon(SERVICE_META[s].icon),
        }))}
      />

      {series.length === 0 ? (
        <EmptyState icon={serviceIcon(meta.icon)} title={`No ${meta.label} reports yet`} message="Your agency hasn't published a report for this service yet. You'll get a notification the moment one goes live." accent={meta.accent} />
      ) : (
        <>
          {/* Month picker — lets client select which month's report to view */}
          <div className='flex flex-wrap items-center gap-3 mb-5 no-print'>
            <span className='text-xs font-semibold text-slate-400 dark:text-slate-500 uppercase tracking-wide'>Report period</span>
            <div className='relative'>
              <select value={selectedReportId || ''} onChange={(e) => setSelectedReportId(Number(e.target.value))}
                className='appearance-none rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 pl-3.5 pr-9 py-2 text-sm font-semibold text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/40'>
                {series.map((r) => <option key={r.id} value={r.id}>{r.period_label}</option>)}
              </select>
              <ChevronDown className='pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400' />
            </div>
          </div>

          {/* Comparison mode selector — hidden when the agency turns it off for this client */}
          {compareVisible && (
            <div className='flex flex-wrap items-center gap-2 mb-5 no-print'>
              <span className='text-xs font-semibold text-slate-400 dark:text-slate-500 uppercase tracking-wide mr-1'>Compare</span>
              <SegmentedControl
                tone='neutral' size='sm' ariaLabel='Comparison mode'
                className='flex-wrap bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl p-1'
                value={mode}
                onChange={(k) => setSearchParams((prev) => { const n = new URLSearchParams(prev); n.set('mode', k); return n; })}
                options={modes.map((m) => ({ key: m.key, label: m.label, icon: m.icon }))}
              />
            </div>
          )}
          {compareVisible && mode === 'custom' && (
            <div className='grid sm:grid-cols-2 gap-3 mb-5 no-print'>
              <CustomRangePicker label='Range A' start={custom.aStart} end={custom.aEnd} onChange={(s, e) => setCustom((c) => ({ ...c, aStart: s, aEnd: e }))} />
              <CustomRangePicker label='Range B' start={custom.bStart} end={custom.bEnd} onChange={(s, e) => setCustom((c) => ({ ...c, bStart: s, bEnd: e }))} />
            </div>
          )}

          {/* All sections in a flex container — order controlled by admin's drag-and-drop */}
          <div className='flex flex-col'>
            {/* On-Page Tasks Performed — SEO only (renamed from "Work Done";
                the stored id stays work_done for saved reports) */}
            {service === "seo" && show("workDone") && (selectedReport?.lists?.work_done || []).length > 0 && (
              <div style={{ order: getOrder('workDone') }} className='mb-6'>
                <div className='card-surface p-5'>
                  <h3 className='text-[15px] font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2 mb-3'><CheckSquare className='w-4 h-4' style={{ color: meta.accent }} /> On-Page Tasks Performed</h3>
                  <ul className='space-y-2'>
                    {(selectedReport?.lists?.work_done || []).map((item, i) => (
                      <li key={i} className='flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300'>
                        <span className='flex-1'>{item.text || '—'}</span>
                        {item.done
                          ? <span className='inline-flex h-5 w-5 items-center justify-center rounded-md bg-emerald-500 text-white shrink-0'><CheckSquare className='w-3.5 h-3.5' /></span>
                          : <span className='inline-flex h-5 w-5 items-center justify-center rounded-md border border-slate-300 dark:border-slate-600 shrink-0' />
                        }
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            )}

            {/* Page Creation & Optimization — SEO only. Each row shows the
                page URL (scheme-guarded, like published-page links) with
                before/after screenshots and an optional note. */}
            {service === 'seo' && show('pageUpdates') && (selectedReport?.lists?.page_updates || []).length > 0 && (
              <div style={{ order: getOrder('pageUpdates') }} className='mb-6'>
                <div className='card-surface p-5'>
                  <h3 className='text-[15px] font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2 mb-3'><Images className='w-4 h-4' style={{ color: meta.accent }} /> Page Creation & Optimization</h3>
                  <div className='space-y-4'>
                    {(selectedReport?.lists?.page_updates || []).map((row, i) => {
                      const link = String(row?.url || '');
                      const isLink = /^https?:\/\//i.test(link);
                      const shot = (src, alt) => (/^https?:\/\//i.test(String(src || ''))
                        ? <img src={src} alt={alt} className='w-full h-40 object-contain rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800' loading='lazy' />
                        : null);
                      return (
                        <div key={i} className='rounded-xl border border-slate-100 dark:border-slate-700 p-3'>
                          {isLink
                            ? <a href={link} target='_blank' rel='noopener noreferrer' className='text-sm font-semibold text-indigo-600 dark:text-indigo-400 hover:underline break-all'>{link}</a>
                            : <span className='text-sm font-semibold text-slate-700 dark:text-slate-300 break-all'>{link || '—'}</span>}
                          {(row?.before || row?.after) && (
                            <div className='grid sm:grid-cols-2 gap-3 mt-2'>
                              {row?.before && <figure><figcaption className='text-[11px] font-semibold text-slate-400 dark:text-slate-500 uppercase tracking-wide mb-1'>Before</figcaption>{shot(row.before, 'Before screenshot')}</figure>}
                              {row?.after && <figure><figcaption className='text-[11px] font-semibold text-slate-400 dark:text-slate-500 uppercase tracking-wide mb-1'>After</figcaption>{shot(row.after, 'After screenshot')}</figure>}
                            </div>
                          )}
                          {row?.note && <p className='text-xs text-slate-500 dark:text-slate-400 mt-2'>{row.note}</p>}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* Core metrics — only cards with an entered figure render; the
                section hides entirely when nothing is filled. SEO's core
                metrics are Google Search Console figures and get an explicit
                heading so the GSC / GA split is visible to the client. */}
            {show('coreMetrics') && coreHasCards && (
              <div style={{ order: getOrder('coreMetrics') }} className='mb-6'>
                {meta.hasPlatforms ? (
                  <div>
                    {visibleCorePlatforms.map(({ platform: p, metrics }) => (
                      <div key={p.key} className='mb-5'>
                        <div className='flex items-center gap-2 mb-3'>
                          <span className='w-3 h-3 rounded-full' style={{ background: p.color }} />
                          <span className='text-sm font-bold text-slate-700 dark:text-slate-300'>{p.label}</span>
                        </div>
                        <div className='grid sm:grid-cols-2 lg:grid-cols-4 gap-4'>
                          {metrics.map((m) => <MetricCard key={`${p.key}-${m.key}`} meta={meta} metric={m} platform={p} series={series} latest={selectedReport} prev={prev} mode={mode} targets={visibleTargets} customSets={customSets} annotations={annotations} selectedIndex={selectedIndex} />)}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div>
                    {service === 'seo' && <div className='text-sm font-bold text-slate-700 dark:text-slate-300 mb-3'>Google Search Console</div>}
                    <div className='grid sm:grid-cols-2 lg:grid-cols-3 gap-4'>
                      {visibleCoreFlat.map((m) => <MetricCard key={m.key} meta={meta} metric={m} platform={null} series={series} latest={selectedReport} prev={prev} mode={mode} targets={visibleTargets} customSets={customSets} annotations={annotations} selectedIndex={selectedIndex} />)}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Google Analytics metrics — SEO only. Only rows with an entered
                figure render; the section hides entirely when none do. */}
            {service === 'seo' && show('gaMetrics') && gaRows.length > 0 && (
              <div style={{ order: getOrder('gaMetrics') }} className='mb-6'>
                <div className='card-surface p-5'>
                  <h3 className='text-[15px] font-semibold text-slate-900 dark:text-slate-100 mb-3'>{selectedReport?.lists?.ga_metrics_title || 'Google Analytics (GA4)'}</h3>
                  <div className='grid sm:grid-cols-2 lg:grid-cols-4 gap-4'>
                    {gaRows.map((m, i) => (
                      <div key={i} className='rounded-2xl bg-slate-50 dark:bg-slate-700/40 border border-slate-200 dark:border-slate-600 p-4'>
                        <div className='text-xs font-semibold text-slate-500 dark:text-slate-400 capitalize'>{m.name.replace(/_/g, ' ')}</div>
                        <div className='text-2xl font-bold text-slate-900 dark:text-slate-100 mt-1'>{Number(m.value).toLocaleString()}</div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Additional (custom) metrics — only cards with an entered
                figure render; the box hides entirely when none do. */}
            {show('customMetrics') && customHasCards && (
              <div style={{ order: getOrder('customMetrics') }} className='mb-6'>
                <div className='card-surface p-5'>
                  <h3 className='text-[15px] font-semibold text-slate-900 dark:text-slate-100 mb-3'>Additional Metrics</h3>
                  <div className='grid sm:grid-cols-2 lg:grid-cols-4 gap-4'>
                    {meta.hasPlatforms
                      ? visibleCustomPlatforms.flatMap(({ platform: p, keys }) => keys
                        .map((key) => {
                          const val = getValue(selectedReport, key, p.key);
                          const prevVal = prev ? getValue(prev, key, p.key) : null;
                          return <CustomMetricCard key={p.key + ':' + key} label={`${p.label} · ${key}`} value={val} delta={compare(val, prevVal, false)} accent={p.color || meta.accent} format={meta.coreMetrics[0]?.format} series={series} metricKey={key} platform={p.key} annotations={annotations} />;
                        }))
                      : visibleCustomFlat.map((key) => {
                        const val = getValue(selectedReport, key, null);
                        const prevVal = prev ? getValue(prev, key, null) : null;
                        const d = compare(val, prevVal, false);
                        return <CustomMetricCard key={key} label={key} value={val} delta={d} accent={meta.accent} format={meta.coreMetrics[0]?.format} series={series} metricKey={key} annotations={annotations} />;
                      })}
                  </div>
                </div>
              </div>
            )}

            {/* Breakdown table(s) */}
            {show('breakdown') && (
              <div style={{ order: getOrder('breakdown') }} className='mb-6'>
                {meta.breakdown2 ? (
                  <>
                    <BreakdownTable meta={meta} series={series} config={{
                      categoryFilter: meta.breakdown.defaults, otherDefaults: meta.breakdown2.defaults,
                      sections: selectedReport?.lists?._breakdown_sections, section: 'primary',
                      title: meta.breakdown.label, subtitle: `Month-by-month counts by ${meta.breakdown.itemNoun}.`,
                    }} />
                    {show('backlinkActivity') && <BreakdownTable meta={meta} series={series} config={{
                      categoryFilter: meta.breakdown2.defaults, otherDefaults: meta.breakdown.defaults,
                      sections: selectedReport?.lists?._breakdown_sections, section: 'backlink', customsFallback: false,
                      title: meta.breakdown2.label, subtitle: `Month-by-month counts by ${meta.breakdown2.itemNoun}.`,
                    }} />}
                  </>
                ) : (
                  <BreakdownTable meta={meta} series={series} />
                )}
              </div>
            )}

            {/* Keyword Ranking Tracker — SEO only */}
            {service === 'seo' && show('keywordRankings') && (
              <div style={{ order: getOrder('keywordRankings') }} className='mb-6'>
                <KeywordRankingTable series={series} accent={meta.accent} />
              </div>
            )}

            {/* Keyword Status Tracker — ORM only */}
            {service === 'orm' && show('keywordStatus') && (
              <div style={{ order: getOrder('keywordStatus') }} className='mb-6'>
                <KeywordStatusView series={series} accent={meta.accent} currentReport={selectedReport} />
              </div>
            )}

            {/* Lists — each list is its own section with its own order slot,
                mirroring the editor's per-list draggable ids (list_<key>). The
                old single block shared one hardcoded 'list_backlinks' slot, so
                reordering lists — or moving them relative to other sections —
                in the editor was ignored here. */}
            {(meta.lists || []).filter((l) => show('list_' + l.key)).map((l) => (
              <div key={l.key} style={{ order: getOrder('list_' + l.key) }} className='mb-6'>
                <ListSection series={series} listPeriod={selectedReport?.period_start} list={l} />
              </div>
            ))}

            {/* Additional Inputs (annotations) */}
            {show('annotations') && annotations.filter(a => a.period_start === selectedReport?.period_start).length > 0 && (
              <div style={{ order: getOrder('annotations') }} className='mb-6'>
                <div className='card-surface p-5'>
                  <h3 className='text-[15px] font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2 mb-3'><MessageSquarePlus className='w-4 h-4' style={{ color: meta.accent }} /> Additional Inputs</h3>
                  <ul className='space-y-2'>
                    {annotations.filter(a => a.period_start === selectedReport?.period_start).map((a) => (
                      <li key={a.id} className='flex items-start gap-2 text-sm text-slate-700 dark:text-slate-300'>
                        <span className='mt-1.5 w-1.5 h-1.5 rounded-full shrink-0' style={{ background: meta.accent }} />
                        {a.note}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            )}

            {/* Achievements */}
            {show('achievements') && (
              <div style={{ order: getOrder('achievements') }} className='mb-6'>
                <AchievementsSection key={service} series={series} accent={meta.accent} />
              </div>
            )}

            {/* Free-form sections — heading set by the agency, one card each */}
            {notes.map((note) => (show(note.id) && note.points.length > 0 ? (
              <div key={note.id} style={{ order: getOrder(note.id) }} className='mb-6'>
                <div className='card-surface p-5'>
                  <h3 className='text-[15px] font-semibold text-slate-900 dark:text-slate-100 mb-3'>{note.title}</h3>
                  <ul className='space-y-2'>
                    {note.points.map((point, i) => (
                      <li key={i} className='flex items-start gap-2 text-sm text-slate-700 dark:text-slate-300'>
                        <span className='mt-1.5 w-1.5 h-1.5 rounded-full shrink-0' style={{ background: meta.accent }} />
                        {point}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            ) : null))}
          </div>
        </>
      )}
    </div>
  );
}

function CustomRangePicker({ label, start, end, onChange }) {
  return (
    <div className='rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-3'>
      <div className='text-xs font-semibold text-slate-500 dark:text-slate-400 mb-2'>{label}</div>
      <div className='grid grid-cols-2 gap-2'>
        <input type='date' value={start || ''} onChange={(e) => onChange(e.target.value, end)} className='rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-2 py-1.5 text-sm text-slate-700 dark:text-slate-200' />
        <input type='date' value={end || ''} onChange={(e) => onChange(start, e.target.value)} className='rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-2 py-1.5 text-sm text-slate-700 dark:text-slate-200' />
      </div>
    </div>
  );
}

function MetricCard({ meta, metric, platform, series, latest, prev, mode, targets, customSets, annotations, selectedIndex }) {
  // Index of the report the user actually selected — NOT simply the last one.
  // Using series.length - 1 here made the delta badges describe the newest
  // month while the headline figure described the selected month.
  const idx = selectedIndex >= 0 ? selectedIndex : series.length - 1;
  const pkey = platform?.key || null;
  const cur = getValue(latest, metric.key, pkey);
  const targetRow = targets.find((t) => t.metric_key === metric.key && (pkey ? t.platform === pkey : !t.platform));
  const target = targetRow ? Number(targetRow.target_value) : null;

  let badge = null, bars = null, sub = null, chartTarget = null, chartTrailing = null;
  // Shared metric formatter + the real period labels for the comparison bars
  // (month names or range names instead of the old ambiguous "Last"/"This").
  const metricFmt = (v) => fmtNum(v, metric.format) + (metric.suffix || '');
  const curShort = shortPeriod(series[idx]?.period_label) || 'This';
  let barLabels = { prev: 'Last', cur: curShort };
  if (mode === 'mom') { const d = momDelta(series, idx, metric.key, pkey, metric.lowerBetter); badge = d; bars = { current: cur, previous: prev ? getValue(prev, metric.key, pkey) : null }; sub = 'vs last period'; barLabels = { prev: idx > 0 ? (shortPeriod(series[idx - 1]?.period_label) || 'Last') : 'Last', cur: curShort }; }
  else if (mode === 'yoy') { const d = yoyDelta(series, idx, metric.key, pkey, metric.lowerBetter); badge = d; bars = { current: cur, previous: d.prev }; sub = d.prev === null ? 'no report from last year' : 'vs same period last year'; barLabels = { prev: d.prev !== null ? 'Last year' : 'Last', cur: curShort }; }
  else if (mode === 'trailing3') { const avg = trailingAvg(series, idx, metric.key, pkey, 3); chartTrailing = series.map((_, i) => trailingAvg(series, i, metric.key, pkey, 3)); sub = `3-mo avg: ${avg === null ? '—' : fmtNum(avg, metric.format)}`; }
  else if (mode === 'trailing6') { const avg = trailingAvg(series, idx, metric.key, pkey, 6); chartTrailing = series.map((_, i) => trailingAvg(series, i, metric.key, pkey, 6)); sub = `6-mo avg: ${avg === null ? '—' : fmtNum(avg, metric.format)}`; }
  // vsTarget returns null when EITHER the value or the target is missing, so
  // distinguish "no goal set" from "no figure entered for this month" — the
  // old single message claimed there was no target when one existed.
  else if (mode === 'target') { const v = vsTarget(cur, target, metric.lowerBetter); chartTarget = target; sub = v ? `${fmtPct(v.pct)} of goal${v.met ? ' · reached' : ` · ${fmtNum(Math.abs(v.remaining), metric.format)} to go`}` : (target === null ? 'No target set' : 'No figure for this month'); }
  else if (mode === 'custom' && customSets) { const a = rangeAggregate(customSets.a, metric.key, pkey); const b = rangeAggregate(customSets.b, metric.key, pkey); badge = compare(b, a, metric.lowerBetter); bars = { current: b, previous: a }; sub = 'range B vs range A'; barLabels = { prev: 'Range A', cur: 'Range B' }; }

  const chartData = series.map((r) => ({ label: r.period_label, shortLabel: shortPeriod(r.period_label), value: getValue(r, metric.key, pkey), periodStart: r.period_start }));
  const color = platform?.color || meta.accent;

  return (
    <div className='card-surface p-4'>
      <div className='flex items-start justify-between gap-2'>
        <div>
          <div className='flex items-center gap-1.5'>
            {platform && <span className='w-2 h-2 rounded-full' style={{ background: platform.color }} />}
            <span className='text-xs font-semibold text-slate-500 dark:text-slate-400 inline-flex items-center gap-1'>
              {platform ? `${platform.label} · ` : ''}{metric.label}
              {/* Pilot: only Organic Clicks carries a definition so far. Remove
                  this gate once the wording is agreed and the rest are written. */}
              {metric.key === 'organic_clicks' && <MetricInfo service={meta.key} metricKey={metric.key} name={metric.label} />}
            </span>
          </div>
          <div className='text-2xl font-bold text-slate-900 dark:text-slate-100 mt-1'>{fmtNum(cur, metric.format)}{metric.suffix || ''}</div>
          {sub && <div className='text-[11px] text-slate-400 dark:text-slate-500 mt-0.5'>{sub}</div>}
        </div>
        {badge && <DeltaPill delta={badge} />}
      </div>
      {bars && <div className='mt-3'><ComparisonBars current={bars.current} previous={bars.previous} color={color} prevLabel={barLabels.prev} curLabel={barLabels.cur} valueFmt={metricFmt} /></div>}
      <div className='mt-3'>
        <TrendChart data={chartData} color={color} target={chartTarget} trailing={chartTrailing} annotations={annotations} height={150} valueFmt={metricFmt} ariaLabel={`${metric.label}${platform ? ' · ' + platform.label : ''} trend`} />
      </div>
    </div>
  );
}

function CustomMetricCard({ label, value, delta, accent, format, series, metricKey, annotations, platform = null }) {
  const chartData = series.map((r) => ({ label: r.period_label, shortLabel: shortPeriod(r.period_label), value: getValue(r, metricKey, platform), periodStart: r.period_start }));
  return (
    <div className='rounded-2xl bg-slate-50 dark:bg-slate-700/40 border border-slate-200 dark:border-slate-600 p-4'>
      <div className='flex items-start justify-between gap-2'>
        <div>
          <span className='text-xs font-semibold text-slate-500 dark:text-slate-400 capitalize'>{label.replace(/_/g, ' ')}</span>
          <div className='text-2xl font-bold text-slate-900 dark:text-slate-100 mt-1'>{fmtNum(value, format)}</div>
          {delta && delta.abs !== null && <div className='text-[11px] text-slate-400 dark:text-slate-500 mt-0.5'>vs last: {delta.abs > 0 ? '+' : ''}{fmtRaw(delta.abs)}</div>}
        </div>
        {delta && delta.abs !== null && <DeltaPill delta={delta} />}
      </div>
      <div className='mt-2'>
        <TrendChart data={chartData} color={accent} annotations={annotations} height={100} valueFmt={fmtRaw} ariaLabel={`${label} trend`} />
      </div>
    </div>
  );
}

// Renders through the shared <Badge> rather than its own class string. It was a
// second implementation of the same pill that ui.jsx also exported (DeltaBadge,
// since removed) with different padding (px-2 vs px-2.5) and weight (bold vs
// semibold), so the same green delta looked different here than on a status pill.
function DeltaPill({ delta }) {
  if (!delta || delta.abs === null || delta.abs === undefined) return <span className='text-xs text-slate-400 dark:text-slate-500 font-medium'>—</span>;
  const up = delta.abs > 0; const flat = delta.abs === 0;
  let good = delta.good; if (flat) good = null;
  const color = good === null ? 'slate' : good ? 'emerald' : 'rose';
  const sign = up ? '+' : '';
  return <Badge color={color}>{sign}{Math.abs(delta.abs) >= 1000 ? Math.round(delta.abs).toLocaleString() : fmtRaw(delta.abs)}{delta.pct !== null ? ` · ${sign}${delta.pct.toFixed(1)}%` : ''}</Badge>;
}

function BreakdownTable({ meta, series, config = {} }) {
  // Options object: nine individual props had grown past the point where the
  // call sites read cleanly. Destructured here so the memo dependency array
  // below still lists the exact values it consumes.
  const { categoryFilter, otherDefaults, sections, section, customsFallback = true, title, subtitle } = config;
  const firstPlatform = meta.platforms?.[0]?.key || null;
  const [platform, setPlatform] = useState(firstPlatform);
  // Switching SEO -> Social reuses this instance, so `platform` stayed null from
  // the SEO render and breakdowns[null] resolved to {} — a table of zero rows
  // with no platform tab highlighted. Re-derive when the service changes.
  useEffect(() => { setPlatform(firstPlatform); }, [firstPlatform]);
  const cats = useMemo(() => {
    const set = new Set();
    series.forEach((r) => {
      if (meta.hasPlatforms) Object.keys(r.breakdowns?.[platform] || {}).forEach((c) => set.add(c));
      else Object.keys(r.breakdowns || {}).forEach((c) => set.add(c));
    });
    let arr = [...set];
    if (categoryFilter) {
      // Saved section markers (lists._breakdown_sections, written by the
      // editor) are authoritative when present — exact even for custom
      // categories. The old name-based filter hardcoded the "other" side's
      // defaults as breakdown2's, which made the Backlink Activity table's
      // filter a tautology (`bkDefaults.includes(c) || !bkDefaults.includes(c)`)
      // and leaked every review category into it. Legacy reports without
      // markers follow the editor's ownership rule: the backlink section owns
      // only its seeded defaults (customsFallback=false); the reviews section
      // owns its defaults plus every category that is not a backlink default.
      const exclude = otherDefaults || [];
      arr = arr.filter((c) => {
        const sec = sections?.[c];
        if (sec) return sec === section;
        if (categoryFilter.includes(c)) return true;
        return customsFallback && !exclude.includes(c);
      });
    }
    return arr;
  }, [series, platform, meta, categoryFilter, otherDefaults, sections, section, customsFallback]);

  const tblTitle = title || meta.breakdown.label;
  const tblSubtitle = subtitle || `Month-by-month counts by ${meta.breakdown.itemNoun}.`;

  const rows = series.map((r) => {
    const bd = meta.hasPlatforms ? (r.breakdowns?.[platform] || {}) : (r.breakdowns || {});
    const total = cats.reduce((a, c) => a + (Number(bd[c]) || 0), 0);
    return { id: r.id, period: r.period_label, short: shortPeriod(r.period_label), ...Object.fromEntries(cats.map((c) => [c, bd[c]])), total };
  }).reverse();

  return (
    <div className='card-surface p-5'>
      <div className='flex flex-wrap items-center justify-between gap-2 mb-3'>
        <div><h3 className='text-[15px] font-semibold text-slate-900 dark:text-slate-100'>{tblTitle}</h3><p className='text-xs text-slate-500 dark:text-slate-400'>{tblSubtitle}</p></div>
        {meta.hasPlatforms && (
          <SegmentedControl
            tone='accent' size='sm' ariaLabel='Platform'
            value={platform}
            onChange={setPlatform}
            options={meta.platforms.map((p) => ({ key: p.key, label: p.label, accent: p.color, accentText: p.colorText }))}
          />
        )}
      </div>
      {rows.length === 0 ? <InlineEmpty>No breakdown data yet.</InlineEmpty> : (
        <div className='overflow-x-auto'>
          <table className='w-full text-sm border-collapse'>
            <thead><tr className='text-left'>
              <th className='px-2 py-2 text-xs font-semibold text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-700'>Period</th>
              {cats.map((c) => <th key={c} className='px-2 py-2 text-xs font-semibold text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-700 whitespace-nowrap'>{c}</th>)}
              <th className='px-2 py-2 text-xs font-semibold text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-700'>Total</th>
            </tr></thead>
            <tbody>
              {rows.map((r) => <tr key={r.id} className='hover:bg-slate-50 dark:hover:bg-slate-700/30'>
                <td className='px-2 py-2 font-medium text-slate-700 dark:text-slate-300 border-b border-slate-100 dark:border-slate-700 whitespace-nowrap'>{r.period}</td>
                {cats.map((c) => <td key={c} className='px-2 py-2 text-slate-600 dark:text-slate-400 border-b border-slate-100 dark:border-slate-700'>{r[c] === '' || r[c] === null || r[c] === undefined ? '—' : fmtRaw(r[c])}</td>)}
                <td className='px-2 py-2 font-bold text-slate-800 dark:text-slate-200 border-b border-slate-100 dark:border-slate-700'>{r.total}</td>
              </tr>)}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// One list per section. The caller renders each visible list in its own order
// slot (the editor gives every list a draggable id, list_<key>); this used to
// be a two-column grid of all lists sharing a single hardcoded order slot.
// The `list: l` alias keeps the rendering body below identical to the old
// grouped version.
function ListSection({ series, listPeriod, list: l }) {
  const periodReport = series.find((r) => r.period_start === listPeriod) || series[series.length - 1];
  const rows = (periodReport?.lists?.[l.key] || []);
  return (
    <div className='card-surface p-5'>
            <div className='flex items-center justify-between mb-3'>
              <h3 className='text-[15px] font-semibold text-slate-900 dark:text-slate-100'>{l.label}</h3>
            </div>
            {rows.length === 0 ? <InlineEmpty>No entries for this period.</InlineEmpty> : (
              <div className='space-y-2 max-h-72 overflow-y-auto'>
                {l.key === 'brand_keywords' ? (
                  <table className='w-full text-sm'><tbody>
                    {rows.map((r, i) => <tr key={i} className='border-b border-slate-50 dark:border-slate-700/50'><td className='py-1.5 font-medium text-slate-700 dark:text-slate-300'>{r.keyword || '—'}</td><td className='py-1.5 text-right text-slate-600 dark:text-slate-400'>{r.position ? `#${fmtRaw(r.position)}` : '—'}</td><td className='py-1.5 text-right text-xs text-slate-400 dark:text-slate-500'>{r.asset || ''}</td></tr>)}
                  </tbody></table>
                ) : l.key === 'reviews' ? (
                  rows.map((r, i) => <div key={i} className='rounded-lg border border-slate-100 dark:border-slate-700 p-2.5'><div className='flex justify-between text-xs'><span className='font-semibold text-slate-700 dark:text-slate-300'>{r.author || 'Anonymous'} · {r.platform || ''}</span><span className='text-amber-500 font-bold'>★ {r.rating || '—'}</span></div>{r.snippet && <p className='text-xs text-slate-500 dark:text-slate-400 mt-1'>{r.snippet}</p>}</div>)
                ) : l.key === 'top_posts' ? (
                  rows.map((r, i) => <div key={i} className='rounded-lg border border-slate-100 dark:border-slate-700 p-2.5'><div className='flex justify-between text-xs'><span className='font-semibold text-slate-700 dark:text-slate-300'>{r.platform} · {r.type}</span><span className='text-slate-400 dark:text-slate-500'>{formatDate(r.date)}</span></div>{r.caption && <p className='text-xs text-slate-600 dark:text-slate-400 mt-1 line-clamp-2'>{r.caption}</p>}<div className='flex gap-3 text-[11px] text-slate-400 dark:text-slate-500 mt-1'><span>❤ {fmtRaw(r.likes)}</span><span>💬 {fmtRaw(r.comments)}</span><span>👁 {fmtRaw(r.reach)}</span></div></div>)
                ) : l.key === 'published_pages' ? (
                  rows.map((r, i) => {
                    // Scheme guard: only http(s) URLs become clickable. This
                    // column is free text, so a `javascript:` URI stored by a
                    // compromised team admin would otherwise execute in the
                    // client's browser on click. Non-link values render as text.
                    const link = String(r.live_link || '');
                    const isLink = /^https?:\/\//i.test(link);
                    return (
                      <div key={i} className='rounded-lg border border-slate-100 dark:border-slate-700 p-2.5'>
                        <div className='flex justify-between text-xs'>
                          {isLink
                            ? <a href={link} target='_blank' rel='noopener noreferrer' className='font-semibold text-indigo-600 dark:text-indigo-400 hover:underline truncate'>{r.blog_title || link || '—'}</a>
                            : <span className='font-semibold text-slate-700 dark:text-slate-300 truncate'>{r.blog_title || link || '—'}</span>}
                          <span className='text-slate-400 dark:text-slate-500 shrink-0'>{formatDate(r.published_date)}</span>
                        </div>
                        <div className='flex items-center gap-2 text-[11px] text-slate-400 dark:text-slate-500 mt-1'>{r.type && <span className='inline-flex items-center gap-1 rounded-md bg-slate-100 dark:bg-slate-700 px-1.5 py-0.5 font-medium'>{r.type}</span>}{r.note && <span className='truncate'>{r.note}</span>}</div>
                      </div>
                    );
                  })
                ) : l.key === 'ga_top_pages' || l.key === 'ga_demographics' ? (
                  /* GA4 tables — driven straight off the column definitions so
                     both share one renderer. */
                  <div className='overflow-x-auto'>
                    <table className='w-full text-sm border-collapse'>
                      <thead>
                        <tr className='border-b border-slate-200 dark:border-slate-700'>
                          {l.columns.map((c) => (
                            <th key={c.key} className={`py-2 text-xs font-semibold text-slate-500 dark:text-slate-400 whitespace-nowrap ${c.type === 'number' ? 'text-right' : 'text-left'}`}>{c.label}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((r, i) => (
                          <tr key={i} className='border-b border-slate-50 dark:border-slate-700/50'>
                            {l.columns.map((c) => (
                              <td key={c.key} className={`py-1.5 whitespace-nowrap ${c.type === 'number' ? 'text-right text-slate-600 dark:text-slate-400' : 'text-left font-medium text-slate-700 dark:text-slate-300'}`}>
                                {c.type === 'number' ? fmtRaw(r[c.key]) : (r[c.key] || '—')}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  rows.map((r, i) => <div key={i} className='flex items-center justify-between text-sm border-b border-slate-50 dark:border-slate-700/50 py-1.5'><span className='text-slate-700 dark:text-slate-300 truncate'>{r.url || r.anchor_text || '—'}</span><span className='text-xs text-slate-400 dark:text-slate-500 ml-2 shrink-0'>{r.type || ''} · {formatDate(r.date)}</span></div>)
                )}
              </div>
            )}
    </div>
  );
}

function AchievementsSection({ series, accent }) {
  const periodsWithAchievements = series.filter(r => (r.achievements || []).some(a => a && a.trim()));
  const years = [...new Set(series.map(r => parseLocalDate(r.period_start).getFullYear()))].filter(Number.isFinite).sort();

  // Anchor the selector to a period that exists in the series. Falling back to
  // new Date() picked the current year, which is absent from `years` whenever
  // every report is older — the <select> then rendered blank and the empty-state
  // message named a year the client had no way of selecting.
  const lastWith = periodsWithAchievements[periodsWithAchievements.length - 1];
  const anchor = parseLocalDate((lastWith || series[series.length - 1] || {}).period_start);
  // Guard the unparseable-date case: a bad value yields NaN here, which blanked
  // the dropdown and printed "undefined" in the empty-state text.
  const anchorYear = Number.isFinite(anchor.getFullYear()) ? anchor.getFullYear() : (years[years.length - 1] ?? 0);
  const anchorMonth = Number.isFinite(anchor.getMonth()) ? anchor.getMonth() + 1 : 1;
  const [selYear, setSelYear] = useState(anchorYear);
  const [selMonth, setSelMonth] = useState(anchorMonth);

  // The initial state is computed on first render, but `series` arrives
  // asynchronously — this component is not remounted when it does, so the year
  // captured at mount may not be one the reports actually cover. Snap back to
  // the newest year on offer rather than leaving the select showing nothing.
  const year = years.includes(selYear) ? selYear : (years[years.length - 1] ?? selYear);

  const filtered = series.filter((r) => {
    const d = parseLocalDate(r.period_start);
    return d.getFullYear() === year && (d.getMonth() + 1) === selMonth;
  });
  const items = filtered.flatMap(r => (r.achievements || []).filter(a => a && a.trim()));

  return (
    <div className='card-surface p-5'>
      <div className='flex flex-wrap items-center justify-between gap-3 mb-4'>
        <div>
          <h3 className='text-[15px] font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2'><Sparkles className='w-4 h-4' style={{ color: accent }} /> Monthly achievements</h3>
          <p className='text-xs text-slate-500 dark:text-slate-400 mt-0.5'>Plain-language wins for the selected period.</p>
        </div>
        <div className='flex items-center gap-2'>
          <div className='relative'>
            <select value={selMonth} onChange={(e) => setSelMonth(Number(e.target.value))} className='appearance-none rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 pl-3 pr-8 py-1.5 text-sm font-medium text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/40'>
              {MONTHS.map((m, i) => <option key={i + 1} value={i + 1}>{m}</option>)}
            </select>
            <ChevronDown className='pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400' />
          </div>
          <div className='relative'>
            <select value={year} onChange={(e) => setSelYear(Number(e.target.value))} className='appearance-none rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 pl-3 pr-8 py-1.5 text-sm font-medium text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/40'>
              {years.map((y) => <option key={y} value={y}>{y}</option>)}
            </select>
            <ChevronDown className='pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400' />
          </div>
        </div>
      </div>
      {items.length === 0 ? (
        <InlineEmpty>No achievements recorded for {MONTHS[selMonth - 1]} {year}.</InlineEmpty>
      ) : (
        <ul className='space-y-2'>
          {items.map((a, i) => (
            <li key={i} className='flex items-start gap-2 text-sm text-slate-700 dark:text-slate-300'>
              <span className='mt-1.5 w-1.5 h-1.5 rounded-full shrink-0' style={{ background: accent }} />
              {a}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
