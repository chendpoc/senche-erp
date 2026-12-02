import { createRoot } from 'react-dom/client';
import { lazy, Suspense, useEffect, useState } from 'react';
import { Archive, Boxes, ChevronDown, ChevronRight, FilePenLine, Filter, Package, PanelLeftClose, PanelLeftOpen, Plus, QrCode, ScanLine, Search, Workflow } from 'lucide-react';
import { DiagramWorkspace } from './DiagramWorkspace';
import { loadDiagram } from './diagram';
import { SampleDialogs, type DialogKind } from './SampleDialogs';
import { actors, canRead, createSample, demoSamples, lookupSample, progress, type Actor, type Sample } from './sample';
import { confirmationGroups, confirmationProgress, productLabel, productPhase } from './product';
import { orderingStep, type FlowNode } from './flow';
import { canViewOrders, orderReady } from './orders';
import './styles.css';

const FormDesigner = lazy(() => import('./form-designer/FormDesigner'));

const storageKey = 'senche.sample-flow-x6.v1';
const sidebarStorageKey = 'senche.sample-flow-x6.sidebar-collapsed';
const formatDate = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
const filters = { all: '全部', pending: '待决策', confirmed: '已确认', orderable: '可订货' } as const;
type SampleFilter = keyof typeof filters;

function matchesFilter(sample: Sample, filter: SampleFilter) {
  if (filter === 'all') return true;
  return filter === 'orderable' ? orderReady(sample) : productPhase(sample) === filter;
}

function loadSamples(): Sample[] {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return demoSamples;
    const samples: unknown = JSON.parse(raw);
    if (Array.isArray(samples) && samples.every((sample) => sample && typeof sample.id === 'string' && typeof sample.name === 'string')) return samples;
  } catch {
    return demoSamples;
  }
  return demoSamples;
}

function defaultStep(sample: Sample, actor: Actor): FlowNode {
  const state = progress(sample);
  const phase = productPhase(sample);
  if (phase === 'confirmed') return orderingStep(sample);
  if (phase !== 'reviewing') return phase === 'pending' ? 'decision' : phase;
  if (actor.role === 'quality' && !state.quality) return 'quality';
  if (actor.role === 'admin' && !state.pricing) return 'pricing';
  return 'review';
}

function App() {
  const [route, setRoute] = useState(() => {
    const designer = window.location.hash === '#form-designer';
    return { designer, visited: designer };
  });
  const [formSessions, setFormSessions] = useState<HTMLDivElement | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {
      return localStorage.getItem(sidebarStorageKey) === 'true';
    } catch {
      return false;
    }
  });
  const [actor, setActor] = useState<Actor>(actors[0]);
  const [samples, setSamples] = useState(loadSamples);
  const [selectedId, setSelectedId] = useState<string | undefined>(() => samples[0]?.id);
  const [diagram, setDiagram] = useState(loadDiagram);
  const [selectedNode, setSelectedNode] = useState<string>(() => samples[0] ? defaultStep(samples[0], actors[0]) : 'created');
  const [filter, setSampleFilter] = useState<SampleFilter>('all');
  const [query, setQuery] = useState('');
  const [dialog, setDialog] = useState<DialogKind>();
  const sample = samples.find((entry) => entry.id === selectedId && canRead(actor, entry));
  const visible = samples.filter((entry) => canRead(actor, entry));
  const readyCount = visible.filter((entry) => productPhase(entry) === 'pending').length;
  const filterQuery = query.trim().toLocaleLowerCase();
  const filtered = visible.filter((entry) => matchesFilter(entry, filter)
    && [entry.name, entry.id, entry.supplier].join(' ').toLocaleLowerCase().includes(filterQuery));

  useEffect(() => {
    function readHash() {
      const designer = window.location.hash === '#form-designer';
      setRoute((previous) => ({ designer, visited: previous.visited || designer }));
    }
    window.addEventListener('hashchange', readHash);
    return () => window.removeEventListener('hashchange', readHash);
  }, []);

  useEffect(() => {
    window.scrollTo(0, 0);
    if (route.designer) setDialog(undefined);
  }, [route.designer]);

  function toggleSidebar() {
    const collapsed = !sidebarCollapsed;
    setSidebarCollapsed(collapsed);
    try {
      localStorage.setItem(sidebarStorageKey, String(collapsed));
    } catch {
      // The current page still keeps the preference when storage is unavailable.
    }
  }

  function pick(entry: Sample, person = actor) {
    setSelectedId(entry.id);
    setSelectedNode(defaultStep(entry, person));
  }

  function switchActor(person: Actor) {
    setActor(person);
    setQuery('');
    const current = sample && canRead(person, sample) ? sample : samples.find((entry) => canRead(person, entry) && matchesFilter(entry, filter));
    if (current) pick(current, person);
    else setSelectedId(undefined);
  }

  function setFilter(nextFilter: SampleFilter) {
    setSampleFilter(nextFilter);
    if (sample && matchesFilter(sample, nextFilter)) return;
    const next = visible.find(entry => matchesFilter(entry, nextFilter));
    if (next) pick(next);
    else setSelectedId(undefined);
  }

  function store(next: Sample[]) {
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      throw new Error('浏览器无法保存数据，请检查存储空间后重试。');
    }
    setSamples(next);
  }

  function update(updated: Sample) {
    store(samples.map((entry) => entry.id === updated.id ? updated : entry));
    const phase = productPhase(updated);
    if (sample && productPhase(sample) !== phase && phase !== 'reviewing') {
      setSelectedNode(defaultStep(updated, actor));
      if (!matchesFilter(updated, filter)) setSampleFilter('all');
    }
  }

  function create(data: FormData) {
    const entry = createSample(samples, actor, data);
    store([entry, ...samples]);
    setSampleFilter('all');
    setQuery('');
    pick(entry);
    setDialog('qr');
  }

  function lookup(code: string) {
    const result = lookupSample(samples, actor, code);
    if (!result) return false;
    if (!matchesFilter(result, filter)) setSampleFilter('all');
    setQuery('');
    pick(result);
    return true;
  }

  const state = sample ? progress(sample) : undefined;
  const sidebarToggleLabel = sidebarCollapsed ? '展开工作区' : '折叠工作区';
  return <>
    <header className="topbar">
      <div className="brand"><span className="brand-mark"><Boxes size={22} strokeWidth={1.9} /></span><span>Senche <b>ERP</b></span></div>
      <span className="top-divider" />
      <span className="top-section">样品管理</span>
      <div className="role-picker">
        <span className="role-sandbox">演示环境</span>
        <label className="role-select"><span className="role-avatar">{actor.initials}</span>
          <select value={actor.id} aria-label="切换演示角色" onChange={(event) => {
            const person = actors.find((entry) => entry.id === event.target.value);
            if (person) switchActor(person);
          }}>{actors.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select>
          <ChevronDown size={14} className="role-chevron" />
        </label>
      </div>
    </header>
    <div className="workbench-shell" data-sidebar-collapsed={sidebarCollapsed}>
      <aside className="workbench-sidebar">
        <nav className="workbench-nav" aria-label="工作区导航">
          <div className="workbench-nav-head">
            <h2>工作区</h2>
            <button type="button" className="icon-button workbench-toggle" aria-label={sidebarToggleLabel} title={sidebarToggleLabel}
              aria-expanded={!sidebarCollapsed} aria-controls="workbench-sidebar-content" onClick={toggleSidebar}>
              <span className="workbench-toggle-icon" aria-hidden="true">
                <PanelLeftOpen size={17} className="workbench-toggle-open" />
                <PanelLeftClose size={17} className="workbench-toggle-close" />
              </span>
            </button>
          </div>
          <a href="#sample-flow" aria-current={!route.designer ? 'page' : undefined} aria-label="样品节点流程设计"
            title={sidebarCollapsed ? '样品节点流程设计' : undefined}>
            <Workflow size={17} aria-hidden="true" /><span>样品节点流程设计</span>
          </a>
          <a href="#form-designer" aria-current={route.designer ? 'page' : undefined} aria-label="表单设计"
            title={sidebarCollapsed ? '表单设计' : undefined}>
            <FilePenLine size={17} aria-hidden="true" /><span>表单设计</span>
          </a>
        </nav>
        <div id="workbench-sidebar-content" hidden={sidebarCollapsed}>
          {route.designer && <div ref={setFormSessions} />}
          {!route.designer && <section className="sample-list" aria-label="样品列表">
            <div className="list-title"><Archive size={17} /><h2>样品列表</h2><span className="list-count">{visible.length}</span></div>
            <label className="search"><Search size={15} /><input type="search" aria-label="搜索样品" placeholder="搜索名称或编号" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
            <div className="filters" aria-label="筛选样品">
              {(Object.keys(filters) as SampleFilter[]).map(option => <button key={option} type="button"
                aria-pressed={filter === option} onClick={() => setFilter(option)}>
                {option === 'pending' && <Filter size={12} />}{filters[option]}{option === 'pending' && <span>{readyCount}</span>}
              </button>)}
            </div>
            <div className="sample-rows">
              {filtered.map((entry) => {
                const phase = productPhase(entry);
                return <button key={entry.id} type="button" className="sample-row" aria-current={sample?.id === entry.id ? 'true' : undefined} onClick={() => pick(entry)}>
                  <span className="sample-row-name">{entry.name}</span>
                  <span className="sample-row-meta"><span className="mono">{entry.id}</span><span className={phase === 'eliminated' ? 'row-state is-eliminated' : phase !== 'reviewing' ? 'row-state is-ready' : 'row-state'}>
                    {phase === 'confirmed' ? `已确认 · ${orderReady(entry) ? '可订货' : `${confirmationProgress(entry)}/${confirmationGroups.length}`}` : productLabel(entry)}
                  </span></span>
                  {Boolean(entry.order?.records.length) && canViewOrders(actor, entry) &&
                    <span className="sample-order-summary">订货 {entry.order!.records.length} 笔 · 已下单 {entry.order!.records.filter(row => row.stage === 'placed').length} 笔</span>}
                </button>;
              })}
              {filtered.length === 0 && <p className="empty-list">没有符合条件的样品。</p>}
            </div>
          </section>}
        </div>
      </aside>
      {!route.designer && <main>
        <nav className="breadcrumbs" aria-label="当前位置"><span>样品管理</span><ChevronRight size={12} /><strong>样品节点流程设计</strong></nav>
        <div className="page-title">
          <h1>样品节点流程设计</h1>
          <div className="page-actions">
            <button className="secondary" type="button" onClick={() => setDialog('scan')}><ScanLine size={17} />扫码查找</button>
            <button className="primary" type="button" onClick={() => setDialog('create')}><Plus size={18} />提交样品</button>
          </div>
        </div>
        <div className="workspace">
          {sample && state && (
            <section className="sample-overview" aria-label="样品概况">
              <div className="sample-ident">
                <span className="sample-icon"><Package size={24} strokeWidth={1.8} /></span>
                <div><div className="sample-code mono">{sample.id}</div><h2>{sample.name}</h2></div>
              </div>
              <dl className="summary-data">
                <div><dt>供应商</dt><dd>{sample.supplier}</dd></div>
                <div><dt>提交时间</dt><dd>{formatDate.format(new Date(sample.createdAt))}</dd></div>
                <div><dt>入库状态</dt><dd><span className={`summary-pip ${state.received ? 'complete' : ''}`} />{state.received ? '已入库' : '待入库'}</dd></div>
                <div><dt>业务状态</dt><dd><span className={`summary-pip ${state.ready ? 'complete' : ''}`} />{productLabel(sample)}</dd></div>
              </dl>
              <button type="button" className="secondary code-button" onClick={() => setDialog('qr')}><QrCode size={16} />样品码</button>
            </section>
          )}
          <DiagramWorkspace diagram={diagram} onEdit={setDiagram} sample={sample} actor={actor}
            selected={selectedNode} onSelect={setSelectedNode} onChangeSample={update} showCode={() => setDialog('qr')} />
        </div>
      </main>}
      {route.visited && <div className="workbench-designer" hidden={!route.designer}>
        <Suspense fallback={<main aria-live="polite">正在加载表单设计器…</main>}>
          <FormDesigner active={route.designer} sessionTarget={formSessions} />
        </Suspense>
      </div>}
    </div>
    {!route.designer && dialog && <SampleDialogs key={dialog} kind={dialog} sample={sample} close={() => setDialog(undefined)} create={create} lookup={lookup} />}
  </>;
}

createRoot(document.getElementById('root')!).render(<App />);
