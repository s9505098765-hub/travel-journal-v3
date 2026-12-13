import { initializeApp, deleteApp } from 'https://www.gstatic.com/firebasejs/13.1.0/firebase-app.js';
import { getAuth, signInAnonymously } from 'https://www.gstatic.com/firebasejs/13.1.0/firebase-auth.js';
import { getFirestore, doc, collection, getDoc, getDocsFromServer, getDocFromServer, setDoc, deleteDoc, updateDoc, onSnapshot, writeBatch, serverTimestamp, deleteField } from 'https://www.gstatic.com/firebasejs/13.1.0/firebase-firestore.js';

'use strict';
const $ = id => document.getElementById(id);
const KEY_DEMO = 'travel-journal-collab-demo-v1';
const KEY_CONFIG = 'travel-journal-collab-firebase';
const OLD_KEY = 'travel-journal-mobile-v1';
const labels = {sight:'景點',food:'餐飲',transport:'交通',hotel:'住宿',shop:'購物',other:'其他'};
const categoryEmoji = {sight:'📸',food:'🍜',transport:'🚃',hotel:'🏨',shop:'🛍️',other:'📌'};
const iconEdit='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L9 17l-4 1 1-4Z"/></svg>';
const iconBin='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M5 6l1 14h12l1-14M10 10v6M14 10v6"/></svg>';
const emptyState = () => ({title:'我的旅行', destination:'', days:[], plans:[]});
const readJson = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const validState = v => v && typeof v.title === 'string' && typeof v.destination === 'string' && Array.isArray(v.days) && Array.isArray(v.plans) && v.days.every(d=>typeof d.id==='string' && /^\d{4}-\d{2}-\d{2}$/.test(d.date)) && v.plans.every(p=>typeof p.id==='string' && typeof p.dayId==='string' && typeof p.title==='string');
const candidate = readJson(KEY_DEMO, null) || readJson(OLD_KEY, null);
let state = validState(candidate) ? candidate : emptyState();
let ledger=[], ledgerReady=true;
let config = null, fbApp = null, auth = null, db = null, user = null;
let connected = false, currentTripId = null, unsubs = [], memberCount = 0;
let tripIds = [], tripNames = {}, busy = false, toastTimer, lastFocus = null;
let dragState = null, pendingRerender = false;
const sortExpanded = new Set();
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uid=()=>crypto.randomUUID ? crypto.randomUUID() : String(Date.now())+Math.random().toString(36).slice(2);
const byDate=()=>[...state.days].sort((a,b)=>a.date.localeCompare(b.date));
const chronologicalSort = (a,b) => (a.time||'99:99').localeCompare(b.time||'99:99') || (a.created||0)-(b.created||0) || a.id.localeCompare(b.id);
const hasManualOrder = dayId => state.plans.some(p => p.dayId===dayId && Number.isSafeInteger(p.sortOrder) && p.sortOrder>=0);
const plansFor = id => {
 const rows=state.plans.filter(p=>p.dayId===id);
 if(hasManualOrder(id)) return rows.sort((a,b)=>{
  const n = p => Number.isSafeInteger(p.sortOrder)&&p.sortOrder>=0 ? p.sortOrder : Number.MAX_SAFE_INTEGER;
  return n(a)-n(b) || chronologicalSort(a,b);
 });
 return rows.sort(chronologicalSort);
};
const mapSearch=place=>'https://www.google.com/maps/search/?'+new URLSearchParams({api:'1',query:place}).toString();
const mapNavigation=(place,mode='driving')=>'https://www.google.com/maps/dir/?'+new URLSearchParams({api:'1',destination:place,travelmode:mode}).toString();
// Google Maps 行動網頁最多支援 3 個中途點，分段以保留每個景點與順序。
function routeParts(dayId){
 const sites=plansFor(dayId).filter(p=>p.place?.trim()).map(p=>p.place.trim());
 if(sites.length<2)return sites.length?[sites]:[];
 const parts=[];
 for(let from=0;from<sites.length-1;from+=4){const chunk=sites.slice(from,from+5);if(chunk.length>=2)parts.push(chunk);}
 return parts;
}
function mapRoute(points,mode='driving'){
 if(points.length===1)return mapNavigation(points[0],mode);
 const params=new URLSearchParams({api:'1',origin:points[0],destination:points.at(-1),travelmode:mode});
 if(points.length>2)params.set('waypoints',points.slice(1,-1).join('|'));
 return 'https://www.google.com/maps/dir/?'+params.toString();
}

const niceDate=s=>{if(!/^\d{4}-\d{2}-\d{2}$/.test(s||''))return s; const [y,m,d]=s.split('-').map(Number);return new Intl.DateTimeFormat('zh-TW',{month:'numeric',day:'numeric',weekday:'short'}).format(new Date(y,m-1,d));};
const nextDate=()=>{const ds=byDate(),v=ds.length?ds.at(-1).date:new Date().toLocaleDateString('en-CA');const [y,m,d]=v.split('-').map(Number);const dt=ds.length?new Date(y,m-1,d+1):new Date();return `${dt.getFullYear()}-${String(dt.getMonth()+1).padStart(2,'0')}-${String(dt.getDate()).padStart(2,'0')}`;};
function toast(s){const e=$('toast');e.textContent=s;e.classList.add('visible');clearTimeout(toastTimer);toastTimer=setTimeout(()=>e.classList.remove('visible'),3600);}
function fail(e, pre='操作失敗'){console.error(e);let msg=e?.code==='permission-denied'?'權限不足：請確認 Firestore 規則已貼上並發布':e?.code==='unavailable'?'目前無法連線，請檢查網路':e?.code==='auth/operation-not-allowed'?'請先在 Firebase 啟用「匿名」登入':e?.message||'請確認網路與雲端設定';toast(`${pre}：${msg}`);}
function setNotice(mode, heading, detail, button){const el=$('cloudNotice');el.className='notice'+(mode?' '+mode:'');$('noticeHeading').textContent=heading;$('noticeText').textContent=detail;$('noticeAction').textContent=button;el.hidden=false;}
function saveDemo(){try{localStorage.setItem(KEY_DEMO,JSON.stringify(state));}catch{toast('本機儲存空間不足')}render();}
function saveTrips(){localStorage.setItem('travel-journal-trips-'+config.projectId,JSON.stringify(tripIds));localStorage.setItem('travel-journal-tripnames-'+config.projectId,JSON.stringify(tripNames));}
function rememberTrip(id,name){if(!tripIds.includes(id))tripIds.push(id);if(name)tripNames[id]=name;saveTrips();}
function renderTripBar(){if(!connected)return;$('tripSelect').innerHTML=tripIds.map(id=>`<option value="${esc(id)}" ${id===currentTripId?'selected':''}>${esc(tripNames[id]||('旅程 '+id.slice(0,6)))}</option>`).join('');$('tripSelect').disabled=!tripIds.length;}
function render(){
 if(dragState){pendingRerender=true;return;}
 $('tripTitle').textContent=state.title||'我的旅行';$('tripDestination').textContent=state.destination||'下一站去哪裡？';
 $('dayCount').textContent=String(state.days.length);$('planCount').textContent=String(state.plans.length);
 $('collabPill').textContent=connected?'☁️ 雲端同步':'📱 本機預覽';$('memberPill').textContent=connected?`👥 ${memberCount||1} 人加入旅程`:'🔒 尚未啟用共編';
 const dates=byDate();$('tripPeriod').textContent=dates.length?`${dates[0].date} － ${dates.at(-1).date}`:'把每一天的精彩，收進這裡。';
 $('dayTabs').innerHTML=dates.map((d,i)=>`<button class="chip" data-jump="${esc(d.id)}">DAY ${i+1} · ${esc(niceDate(d.date))}</button>`).join('');
 $('days').innerHTML=dates.length?dates.map((d,i)=>{
  const plans=plansFor(d.id),spots=plans.filter(p=>p.place?.trim()),isCustom=hasManualOrder(d.id),expanded=sortExpanded.has(d.id);
  const body=plans.length?plans.map((p,j)=>`<article class="plan timeline-plan" data-plan-id="${esc(p.id)}" data-day-id="${esc(d.id)}">
    <div class="drag-col"><button type="button" class="drag-handle" data-grip="${esc(p.id)}" aria-label="按住拖曳 ${esc(p.title)} 排序" title="按住拖曳排序">⠿</button><span class="tl-dot"></span></div>
    <div class="ptime"><span class="ptime-main">${esc(p.time||'待安排')}</span><span class="ptime-order">${String(j+1).padStart(2,'0')}</span></div>
    <div class="plan-details"><div class="plan-title">${esc(p.title)}</div><div class="plan-info"><span class="kind ${esc(p.category||'other')}">${categoryEmoji[p.category]||'📌'} ${esc(labels[p.category]||'其他')}</span></div>
      ${p.place?`<div class="plan-place">📍 ${esc(p.place)}</div><div class="map-links"><a href="${esc(mapSearch(p.place))}" target="_blank" rel="noopener noreferrer">查看地圖 ↗</a><a class="nav-link" href="${esc(mapNavigation(p.place))}" target="_blank" rel="noopener noreferrer">導航前往 ↗</a></div>`:''}
      ${p.note?`<div class="plan-note">${esc(p.note)}</div>`:''}
      ${expanded?`<div class="move-controls"><button class="mini-move" data-action="move-up" data-id="${esc(p.id)}" ${j===0?'disabled':''}>↑ 上移</button><button class="mini-move" data-action="move-down" data-id="${esc(p.id)}" ${j===plans.length-1?'disabled':''}>↓ 下移</button></div>`:''}
    </div>
    <button class="iconbtn edit-plan-btn" aria-label="編輯 ${esc(p.title)}" data-action="edit-plan" data-id="${esc(p.id)}">${iconEdit}</button>
  </article>`).join(''):'<div class="no-plan">這天還沒有行程，先來新增第一站 ✨</div>';
  return `<section class="day" id="day-${esc(d.id)}"><div class="day-head"><div class="day-heading"><div class="day-num">DAY<br>${i+1}</div><div><div class="day-title">${esc(niceDate(d.date))}</div><div class="day-sub">${d.title?esc(d.title)+' ・ ':''}${plans.length} 個行程 ${isCustom?'· 自訂順序':'· 依時間排列'}</div></div></div><div class="day-head-actions"><button class="iconbtn" data-action="edit-date" data-id="${esc(d.id)}" aria-label="編輯日期">${iconEdit}</button><button class="iconbtn" data-action="delete-date" data-id="${esc(d.id)}" aria-label="刪除日期">${iconBin}</button></div></div>
   <div class="day-features"><button class="feature-btn" data-action="toggle-sort" data-id="${esc(d.id)}" aria-pressed="${expanded?'true':'false'}">↕ ${expanded?'收起排序':'排序行程'}</button><button class="feature-btn map-feature" data-action="open-route" data-id="${esc(d.id)}" ${spots.length?'':'disabled'}>🗺️ 今日路線 ${spots.length?'('+spots.length+' 站)':''}</button></div>
   ${expanded?`<div class="reorder-hint">按住左側 ⠿ 拖曳排序；也能用 ↑ ↓ 移動。${connected?'排序會同步給所有朋友。':'目前只在這部手機保存。'} ${isCustom?`<button class="reset-sort" data-action="reset-sort" data-id="${esc(d.id)}">恢復時間排序</button>`:''}</div>`:''}
   <div class="plan-list timeline-list" data-sort-day="${esc(d.id)}">${body}</div><button class="add-in-day" data-action="new-plan" data-id="${esc(d.id)}">＋ 加入這天的行程</button></section>`;
 }).join(''):`<div class="empty"><div class="empty-ill">🧳</div><h3>新的旅程，從這裡開始</h3><p>先新增日期，再安排景點、餐廳、住宿和交通。${connected?'邀請朋友一起填行程更快！':''}</p><button class="btn primary" data-action="new-date">＋ 新增第一個日期</button></div>`;
 $('footnote').textContent=connected?'☁️ 行程與排序即時同步到共用 Firebase。想變更先後順序，按住左側 ⠿ 拖曳即可。':'⚠️ 目前是本機預覽，內容不會同步到朋友手機。請啟用 Firebase 共編。';
 renderTripBar();
}
function renderMode(){
 $('tripBar').hidden=!connected;
 $('noTrip').hidden=!connected||!!currentTripId;
 $('mainApp').hidden=connected&&!currentTripId;
 $('bottomBar').style.display=connected&&!currentTripId?'none':'';
 $('shareBtn').hidden=connected&&!currentTripId;
 if(connected){$('statusText').textContent='已連線';$('statusDot').classList.add('online');setNotice('online','☁️ 已啟用朋友共編','傳邀請連結給朋友後，就能用不同手機同步新增與修改行程。','邀請朋友');}
 else{setNotice('','🔒 本機預覽模式','目前只存在這支手機。連接 Firebase 後即可多人共編。','啟用朋友共編');}
 render();
}
function modal(title,body){lastFocus=document.activeElement;$('modalTitle').textContent=title;$('modalBody').innerHTML=body;$('modalOverlay').classList.add('active');document.body.style.overflow='hidden';const first=$('modalBody').querySelector('input,select,textarea,button');if(first)setTimeout(()=>first.focus({preventScroll:true}),50);}
function closeModal(){$('modalOverlay').classList.remove('active');$('modalBody').innerHTML='';document.body.style.overflow='';if(lastFocus&&document.contains(lastFocus))lastFocus.focus({preventScroll:true});}
const buttons=(save='儲存')=>`<div class="modal-actions"><button class="btn" type="button" data-action="close">取消</button><button class="btn primary" type="submit">${save}</button></div>`;
function tripModal(create=false){modal(create?'建立新旅程':'編輯旅程',`<form id="tripForm" class="fields" data-create="${create?'1':'0'}"><div class="field"><label for="fTitle">旅程名稱 *</label><input required id="fTitle" maxlength="70" placeholder="例：福岡＋豪斯登堡 5 天 4 夜" value="${create?'':esc(state.title)}"></div><div class="field"><label for="fDest">目的地</label><input id="fDest" maxlength="100" placeholder="例：福岡、日本九州" value="${create?'':esc(state.destination)}"></div>${buttons(create?'建立旅程':'儲存變更')}</form>`);}
function dateModal(id=null){const d=state.days.find(x=>x.id===id);modal(d?'編輯日期':'新增旅遊日期',`<form id="dayForm" class="fields" data-id="${esc(id||'')}"><div class="field"><label for="fDate">旅遊日期 *</label><input type="date" id="fDate" required value="${esc(d?.date||nextDate())}"></div><div class="field"><label for="fDayTitle">這天的主題（可留空）</label><input id="fDayTitle" maxlength="70" placeholder="例：豪斯登堡一日遊" value="${esc(d?.title||'')}"></div>${buttons()}</form>`);}
function planModal(id=null, dayId=null){const p=state.plans.find(x=>x.id===id),days=byDate();if(!days.length){toast('請先新增日期');dateModal();return;}const selected=p?.dayId||dayId||days[0].id;
 modal(p?'編輯行程':'新增行程',`<form id="planForm" class="fields" data-id="${esc(id||'')}"><div class="field"><label for="fPlanDay">哪一天 *</label><select id="fPlanDay" required>${days.map((d,i)=>`<option value="${esc(d.id)}" ${d.id===selected?'selected':''}>DAY ${i+1}｜${esc(d.date)}${d.title?'｜'+esc(d.title):''}</option>`).join('')}</select></div><div class="two"><div class="field"><label for="fTime">時間（可留空）</label><input type="time" id="fTime" value="${esc(p?.time||'')}"></div><div class="field"><label for="fCategory">行程類型</label><select id="fCategory">${Object.entries(labels).map(([k,v])=>`<option value="${k}" ${(p?.category||'sight')===k?'selected':''}>${v}</option>`).join('')}</select></div></div><div class="field"><label for="fPlanTitle">行程名稱 *</label><input id="fPlanTitle" required maxlength="120" placeholder="例：入住飯店、吃拉麵、逛商店街" value="${esc(p?.title||'')}"></div><div class="field"><label for="fPlace">地點（點擊可開地圖）</label><input id="fPlace" maxlength="180" placeholder="例：博多車站、豪斯登堡" value="${esc(p?.place||'')}"></div><div class="field"><label for="fNote">備註（交通、門票、預約事項）</label><textarea id="fNote" maxlength="2000">${esc(p?.note||'')}</textarea></div>${p?`<button type="button" class="btn danger" data-action="delete-plan" data-id="${esc(p.id)}">刪除此行程</button>`:''}${buttons()}</form>`);
}
function setupModal(){modal('啟用雲端共編',`<p class="helper">第一次需要建立一個免費額度可用的 <strong>Firebase 雲端專案</strong>。完成後邀請朋友只需傳連結，朋友不必操作這些設定。</p><ol class="setup-steps"><li>開啟 <a target="_blank" rel="noopener" href="https://console.firebase.google.com/">Firebase 控制台 ↗</a>，建立專案，接著新增 <strong>網頁應用程式 &lt;/&gt;</strong>。</li><li>在 <strong>Authentication → Sign-in method</strong> 開啟「匿名」登入。</li><li>在 <strong>Firestore Database</strong> 建立資料庫（正式模式），開啟「規則」，將壓縮檔內 <code>firestore.rules</code> 完整貼上並發布。</li><li>在專案設定找到網頁 App 的 <strong>firebaseConfig</strong>，整段貼入下方。按下「連結」後即可建立雲端旅程。</li></ol><div class="linknote">請務必設定安全規則，不要使用「任何人皆可讀寫」的測試規則。雲端共編需要網路，Firebase 有免費用量及可能的計費限制。</div><form id="configForm" class="fields" style="margin-top:17px"><div class="field"><label for="fConfig">Firebase 設定（貼上整段 firebaseConfig）</label><textarea id="fConfig" style="min-height:145px" required spellcheck="false" placeholder='const firebaseConfig = {\n  apiKey: "...",\n  authDomain: "...",\n  projectId: "...",\n  appId: "..."\n};'>${config?esc(JSON.stringify(config,null,2)):''}</textarea><div class="hint">貼上 Firebase 控制台產生的設定，不是私人金鑰、Service account JSON 或資料庫規則。</div></div>${buttons('連結 Firebase')}</form>`);}
function parseConfig(raw){let c=null;try{c=JSON.parse(raw);}catch{}
 if(!c){c={};for(const key of ['apiKey','authDomain','projectId','appId','messagingSenderId','storageBucket','measurementId','databaseURL']){const re=new RegExp('(?:["\\\']?'+key+'["\\\']?)\\s*:\\s*["\\\']([^"\\\']+)["\\\']');const m=raw.match(re);if(m)c[key]=m[1];}}
 if(!c?.apiKey||!c?.projectId||!c?.appId||!c?.authDomain||!/^[-\w.]+$/.test(c.projectId))throw new Error('設定缺少 apiKey、authDomain、projectId 或 appId');return c;
}
const encodeConfig=c=>btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(c)))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=/g,'');
const decodeConfig=x=>JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(x.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-x.length%4)%4)),c=>c.charCodeAt(0))));
function hashJoin(){const p=new URLSearchParams(location.hash.replace(/^#/,''));return {code:p.get('join'),config:p.get('cfg')};}
// iOS 主畫面 PWA 與 Safari 的 IndexedDB/localStorage 互相隔離。
// WebKit iOS 17.2+ 僅在「加入主畫面」當下複製 cookies，因此只在邀請頁
// 暫存有期限的邀請資訊，第一次從新裝的 PWA 開啟時用來取得獨立的 Firebase 成員身分。
// 這不是登入身分共用；PWA 會以新匿名成員加入同一旅程。
const HANDOFF_COOKIE='tjournal_join_v23';
function saveInstallHandoff(code,cfg){
 if(!code||!cfg||location.protocol!=='https:')return;
 try {
  const value=encodeURIComponent(JSON.stringify({code,cfg}));
  // 單一 Cookie 上限一般為 4KB，超過便不存，仍可用貼上邀請連結功能。
  if(value.length>3500)return;
  document.cookie=`${HANDOFF_COOKIE}=${value}; Max-Age=7200; Path=/; SameSite=Lax; Secure`;
 }catch(e){console.warn('無法準備主畫面邀請資訊',e);}
}
function readInstallHandoff(){
 try {
  const entry=document.cookie.split('; ').find(v=>v.startsWith(HANDOFF_COOKIE+'='));
  if(!entry)return null;
  const data=JSON.parse(decodeURIComponent(entry.slice(HANDOFF_COOKIE.length+1)));
  if(typeof data?.code!=='string'||typeof data?.cfg!=='string'||!data.code||!data.cfg)return null;
  return data;
 }catch{return null;}
}
function clearInstallHandoff(){document.cookie=`${HANDOFF_COOKIE}=; Max-Age=0; Path=/; SameSite=Lax; Secure`;}
const initialInvite=hashJoin();
// 收到好友邀請的當下寫入暫存 Cookie，必須在 Safari「加入主畫面」前完成。
if(initialInvite.code && initialInvite.config)saveInstallHandoff(initialInvite.code,initialInvite.config);
// 僅在沒有雲端設定的新安裝環境使用 Cookie，避免覆蓋舊旅程或既有帳號。
let cookieHandoff=null;

function inviteLink(code){
 // LINE 官方支援 openExternalBrowser=1，讓聊天室連結由 Safari/Chrome 開啟。
 // 邀請代碼維持在 URL fragment，避免它在伺服器請求中曝光。
 const u=new URL(location.origin+location.pathname);
 u.searchParams.set('openExternalBrowser','1');
 u.hash=new URLSearchParams({join:code,cfg:encodeConfig(config)}).toString();
 return u.toString();
}
async function connect(c){if(busy)return;busy=true;setNotice('','⏳ 連接雲端中','正在驗證設定與匿名登入…','請稍候');$('noticeAction').disabled=true;
 try{
  config=c;localStorage.setItem(KEY_CONFIG,JSON.stringify(c));
  if(fbApp){await deleteApp(fbApp);fbApp=null;}
  fbApp=initializeApp(c);auth=getAuth(fbApp);db=getFirestore(fbApp);
  // 等 Firebase 完成讀取同一瀏覽器內保存的匿名身分，再決定是否建立新身分。
  await auth.authStateReady();
  if(!auth.currentUser)await signInAnonymously(auth);
  user=auth.currentUser;
  if(!user)throw new Error('匿名登入尚未完成');
  tripIds=readJson('travel-journal-trips-'+c.projectId,[]);if(!Array.isArray(tripIds))tripIds=[];
  tripNames=readJson('travel-journal-tripnames-'+c.projectId,{});
  connected=true;
  const {code:directCode}=hashJoin();
  const code=directCode || (cookieHandoff && !directCode ? cookieHandoff.code : null);
  // 保留完整邀請連結（包含 #join 和 #cfg）：
  // LINE 內建瀏覽器「在 Safari 開啟」時必須帶著這段資訊，否則不同瀏覽器的新匿名身分看不到旅程。
  const invitedTripId=code?await joinByInvite(code):null;
  const selected=new URLSearchParams(location.search).get('trip');
  // 邀請連結優先開啟它的旅程，避免使用者本機保存的舊旅程搶先顯示。
  if(invitedTripId)await selectTrip(invitedTripId);
  // 主畫面 PWA 已經擁有自己的匿名登入及旅程清單後，不再需要邀請暫存資訊。
  if(invitedTripId && cookieHandoff && !directCode){
   clearInstallHandoff();
   cookieHandoff=null;
  }
  else if(selected&&tripIds.includes(selected))await selectTrip(selected);
  else if(tripIds.length)await selectTrip(tripIds[0]);
  renderMode();closeModal();toast('共編雲端已連線');
 }catch(e){connected=false;setNotice('error','⚠️ 雲端連線未完成','請確認 Firebase 匿名登入、資料庫及設定。','重新設定');fail(e,'連線未完成');}
 finally{busy=false;$('noticeAction').disabled=false;}
}
async function joinByInvite(code){const invite=await getDoc(doc(db,'invites',code));if(!invite.exists())throw new Error('邀請連結不存在或已失效');const tripId=invite.data().tripId;
 if(!tripId||typeof tripId!=='string')throw new Error('邀請資料格式不正確');
 // 同一瀏覽器再次用邀請網址開啟時，保留既有匿名成員資料，避免反覆寫入而觸發權限拒絕。
 const memberRef=doc(db,'trips',tripId,'members',user.uid);
 if(!(await getDoc(memberRef)).exists()){
  await setDoc(memberRef,{role:'editor',inviteCode:code,joinedAt:serverTimestamp()});
 }
 rememberTrip(tripId,'朋友的旅程');
 const pos=tripIds.indexOf(tripId);if(pos>0){tripIds.splice(pos,1);tripIds.unshift(tripId);saveTrips();}
 return tripId;
}
async function selectTrip(id){if(dragState){dragState=null;pendingRerender=false;}sortExpanded.clear();unsubs.forEach(f=>{try{f();}catch{}});unsubs=[];currentTripId=id;ledger=[];ledgerReady=false;state=emptyState();memberCount=0;renderMode();renderTripBar();
 const trip=doc(db,'trips',id);
 unsubs.push(onSnapshot(collection(trip,'expenses'),snap=>{if(currentTripId!==id)return;ledger=snap.docs.map(d=>({id:d.id,...d.data()}));ledgerReady=true;if($('ledgerView'))ledgerModal();},e=>{ledgerReady=false;fail(e,'讀取分帳');}));
 unsubs.push(onSnapshot(trip,s=>{if(!s.exists()){toast('無法開啟這個旅程，請確認邀請權限');return;}const v=s.data();state.title=v.title||'我的旅行';state.destination=v.destination||'';tripNames[id]=state.title;saveTrips();render();},e=>fail(e,'讀取旅程')));
 unsubs.push(onSnapshot(collection(trip,'days'),s=>{state.days=s.docs.map(d=>({id:d.id,...d.data()}));render();},e=>fail(e,'讀取日期')));
 unsubs.push(onSnapshot(collection(trip,'plans'),s=>{state.plans=s.docs.map(d=>({id:d.id,...d.data()}));render();},e=>fail(e,'讀取行程')));
 unsubs.push(onSnapshot(collection(trip,'members'),s=>{memberCount=s.size;render();},e=>console.warn('members',e)));
}
async function createTrip(title,destination){const r=doc(collection(db,'trips'));
 await setDoc(r,{title,destination,ownerUid:user.uid,createdAt:serverTimestamp(),updatedAt:serverTimestamp()});
 await setDoc(doc(r,'members',user.uid),{role:'owner',joinedAt:serverTimestamp()});
 rememberTrip(r.id,title);await selectTrip(r.id);renderMode();}
async function shareModal(){if(!connected){setupModal();return;}if(!currentTripId){tripModal(true);return;}
 modal('邀請朋友一起編輯',`<p class="helper">把邀請連結傳給朋友。從 LINE 點擊可用 Safari／Chrome 開啟同一趟旅程。<strong>iPhone 加入主畫面請先在 Safari 用完整邀請連結成功進入旅程，再點「分享 → 加入主畫面」，新增完成後要從新圖示測試。</strong>若主畫面仍看不到，請在主畫面 APP「⋯ → 使用共編連結重新加入」貼上原始邀請連結一次；之後會記住該旅程。</p><div class="copy-value">目前已加入 <strong>${memberCount||1} 人</strong></div><button class="btn primary" style="margin-top:15px;width:100%" id="makeInviteBtn" data-action="make-invite">🔗 建立共編邀請連結</button><div id="inviteResult"></div><p class="linknote" style="margin-top:16px">任何取得邀請連結的人都可加入並編輯，請只傳給信任的朋友。完成加入後，對方的權限會保留，清除邀請連結不會自動移除已加入成員。</p>`);
}
async function createInvite(){const b=$('makeInviteBtn');if(b){b.disabled=true;b.textContent='建立連結中…';}
 try{const inv=doc(collection(db,'invites'));await setDoc(inv,{tripId:currentTripId,createdBy:user.uid,createdAt:serverTimestamp()});const link=inviteLink(inv.id);$('inviteResult').innerHTML=`<div class="field" style="margin-top:14px"><label for="shareUrl">LINE 共編連結（直開 Safari／Chrome）</label><textarea class="link-input" id="shareUrl" readonly>${esc(link)}</textarea></div><div class="invite-action"><button class="btn primary" data-action="copy-invite">📋 複製連結</button><button class="btn" data-action="native-share">📤 分享給朋友</button></div>`;toast('已建立 LINE 直開瀏覽器的共編連結');}
 catch(e){fail(e,'無法建立邀請連結');if(b){b.disabled=false;b.textContent='🔗 重新建立連結';}}
}
async function copyText(v){try{await navigator.clipboard.writeText(v);toast('已複製，可以貼到 LINE');}catch{const t=document.createElement('textarea');t.value=v;document.body.appendChild(t);t.select();const ok=document.execCommand('copy');t.remove();toast(ok?'已複製，可以貼到 LINE':'請長按文字欄位複製');}}
async function nativeShare(){const url=$('shareUrl')?.value;if(!url)return;try{if(navigator.share)await navigator.share({title:'一起編輯旅遊行程',text:`邀請你一起規劃「${state.title}」`,url});else await copyText(url);}catch(e){if(e.name!=='AbortError')fail(e,'分享失敗');}}
async function persistTrip(title,dest){if(connected){await updateDoc(doc(db,'trips',currentTripId),{title,destination:dest,updatedAt:serverTimestamp()});}else{state.title=title;state.destination=dest;saveDemo();}}
async function persistDate(id,date,title){if(connected){const r=id?doc(db,'trips',currentTripId,'days',id):doc(collection(db,'trips',currentTripId,'days'));await setDoc(r,{date,title,updatedAt:serverTimestamp()});}else{const d=state.days.find(x=>x.id===id);if(d){d.date=date;d.title=title;}else state.days.push({id:uid(),date,title});saveDemo();}}
function orderValueFor(p,existing){
 if(existing && existing.dayId===p.dayId && Number.isSafeInteger(existing.sortOrder))return existing.sortOrder;
 if(!hasManualOrder(p.dayId))return null;
 const scores=state.plans.filter(x=>x.dayId===p.dayId && x.id!==existing?.id && Number.isSafeInteger(x.sortOrder)).map(x=>x.sortOrder);
 return Math.min((scores.length?Math.max(...scores):0)+1024,1000000000);
}
async function persistPlan(id,p){
 const existing=state.plans.find(x=>x.id===id),sortOrder=orderValueFor(p,existing);
 const row={...p,created:existing?.created||Date.now()};
 if(sortOrder!==null)row.sortOrder=sortOrder;
 if(connected){
  const r=id?doc(db,'trips',currentTripId,'plans',id):doc(collection(db,'trips',currentTripId,'plans'));
  await setDoc(r,{...row,updatedBy:user.uid,updatedAt:serverTimestamp()});
 }else{
  if(existing){for(const key of Object.keys(existing))if(!(key in row)&&key!=='id')delete existing[key];Object.assign(existing,row);}
  else state.plans.push({...row,id:uid()});
  saveDemo();
 }
}
async function deletePlan(id){if(!confirm('確定刪除這項行程？其他朋友也會同步看不到。'))return;try{if(connected)await deleteDoc(doc(db,'trips',currentTripId,'plans',id));else{state.plans=state.plans.filter(x=>x.id!==id);saveDemo();}closeModal();toast('行程已刪除');}catch(e){fail(e,'刪除失敗');}}
async function deleteDate(id){const d=state.days.find(x=>x.id===id);if(!d||!confirm(`刪除 ${d.date} 這一天？當天所有行程會一起刪除，且其他朋友的畫面也會同步變更。`))return;
 try{if(connected){const p=state.plans.filter(x=>x.dayId===id);if(p.length>380){toast('當天行程過多，請先分批刪除');return;}const batch=writeBatch(db);p.forEach(x=>batch.delete(doc(db,'trips',currentTripId,'plans',x.id)));batch.delete(doc(db,'trips',currentTripId,'days',id));await batch.commit();}else{state.days=state.days.filter(x=>x.id!==id);state.plans=state.plans.filter(x=>x.dayId!==id);saveDemo();}toast('日期已刪除');}catch(e){fail(e,'刪除日期失敗');}}
function safeName(s){return(s||'旅遊行程').replace(/[\\/:*?"<>|]/g,'_').slice(0,45);}
function download(content,name,mime='application/json'){const url=URL.createObjectURL(new Blob([content],{type:mime}));const a=document.createElement('a');a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),10000);}
function exportBackup(){download(JSON.stringify({...state,exportedAt:new Date().toISOString()},null,2),`旅程手帳_${safeName(state.title)}.json`);toast('行程備份已匯出');}
function copyItinerary(){const lines=[`✈️ ${state.title}`,state.destination?'📍 '+state.destination:''];byDate().forEach((d,i)=>{lines.push('',`DAY ${i+1}｜${d.date}｜${d.title||''}`);plansFor(d.id).forEach(p=>{lines.push(`${p.time||'待安排'}｜${p.title}${p.place?'｜'+p.place:''}`);if(p.note)lines.push('備註：'+p.note);});});return lines.join('\n');}
let pendingImport=null, importing=false;
function validateImport(data){
 if(!validState(data)||!data.title.trim()||data.title.length>70||data.destination.length>100)throw Error('旅程格式或名稱不正確');
 const ids=new Set(), dates=new Set();
 for(const d of data.days){if(!d.id||ids.has(d.id)||dates.has(d.date)||typeof (d.title??'')!=='string'||(d.title||'').length>70)throw Error('日期重複或格式錯誤');ids.add(d.id);dates.add(d.date);}
 for(const p of data.plans){if(!ids.has(p.dayId)||!p.title.trim()||p.title.length>120)throw Error('行程名稱或日期不正確');for(const [k,n] of [['time',8],['place',180],['note',2000]])if(typeof (p[k]??'')!=='string'||(p[k]||'').length>n)throw Error('行程欄位格式錯誤');}
 return data;
}
async function importBackup(file){if(!file||importing)return;try{
 const data=validateImport(JSON.parse(await file.text()));pendingImport={data,target:currentTripId,cloud:connected};
 modal('選擇匯入模式',`<p class="helper"><strong>${esc(data.title)}</strong><br>${data.days.length} 天・${data.plans.length} 筆行程<br>目前旅程：${esc(state.title)}</p><div class="actions-menu"><button class="action-row" data-action="import-replace"><span class="lead">🔄</span><span>覆蓋行程<small>取代目前日期與行程，保留共編連結</small></span></button><button class="action-row" data-action="import-merge"><span class="lead">➕</span><span>合併行程<small>保留原資料，略過完全相同的項目</small></span></button><button class="action-row" data-action="import-new" ${connected?'':'disabled'}><span class="lead">✈️</span><span>建立新旅程<small>${connected?'獨立建立，不影響原旅程':'請先啟用雲端共編'}</small></span></button><button class="action-row" data-action="export">💾 先匯出目前旅程備份</button></div>`);
 }catch(e){fail(e,'匯入失敗');}}
const planKey=p=>JSON.stringify([p.dayId,p.time||'',p.title,p.place||'',p.note||'',labels[p.category]?p.category:'other']);
async function applyImport(mode){
 if(importing||!pendingImport)return;const {data,target,cloud}=pendingImport;
 if(cloud!==connected||target!==currentTripId){toast('旅程已切換，請重新選擇檔案');return;}
 if(mode==='new'&&!connected){toast('請先啟用雲端共編');return;}
 if(connected&&!target&&mode!=='new'){toast('請先建立旅程');return;}
 if(!confirm(mode==='replace'?'確定覆蓋目前旅程？所有共編成員將同步看到新版，請先備份。':mode==='merge'?'確定合併行程？':'確定建立獨立新旅程？'))return;
 importing=true;const buttons=[...$('modalBody').querySelectorAll('button')];buttons.forEach(b=>b.disabled=true);
 try{
 let old=state;
 if(connected&&mode!=='new'){
 const root=doc(db,'trips',target);const [t,d,p]=await Promise.all([getDocFromServer(root),getDocsFromServer(collection(root,'days')),getDocsFromServer(collection(root,'plans'))]);
 old={title:t.data().title,destination:t.data().destination,days:d.docs.map(x=>({id:x.id,...x.data()})),plans:p.docs.map(x=>({id:x.id,...x.data()}))};
 }
 const base=mode==='merge'?old:{days:[],plans:[]};const days=[...base.days],plans=[...base.plans],mapping=new Map(),addedDays=[],addedPlans=[];
 const makeId=()=>uid();
 for(const d of data.days){let row=days.find(x=>x.date===d.date);if(!row){row={id:makeId(),date:d.date,title:d.title||''};days.push(row);addedDays.push(row);}mapping.set(d.id,row.id);}
 const keys=new Set(plans.map(planKey));
 for(const [i,p] of data.plans.entries()){const row={id:makeId(),dayId:mapping.get(p.dayId),title:p.title,time:p.time||'',place:p.place||'',note:p.note||'',category:labels[p.category]?p.category:'other',created:Date.now()+i};if(mode!=='merge'&&Number.isSafeInteger(p.sortOrder)&&p.sortOrder>=0&&p.sortOrder<=1000000000)row.sortOrder=p.sortOrder;const key=planKey(row);if(mode==='merge'&&keys.has(key))continue;keys.add(key);plans.push(row);addedPlans.push(row);}
 const title=mode==='merge'?old.title:data.title,destination=mode==='merge'?old.destination:data.destination;
 if(connected){
 const count=addedDays.length+addedPlans.length+(mode==='replace'?old.days.length+old.plans.length+1:0);
 if(count>450)throw Error('資料超過單次安全匯入上限（450 筆寫入），請拆分檔案');
 if(mode==='replace')download(JSON.stringify(old,null,2),`覆蓋前備份_${safeName(old.title)}.json`);
 let tripId=target;if(mode==='new'){await createTrip(title,destination);tripId=currentTripId;}
 const root=doc(db,'trips',tripId),batch=writeBatch(db);
 if(mode==='replace'){old.plans.forEach(x=>batch.delete(doc(root,'plans',x.id)));old.days.forEach(x=>batch.delete(doc(root,'days',x.id)));batch.update(root,{title,destination,updatedAt:serverTimestamp()});}
 for(const {id,...d} of addedDays)batch.set(doc(root,'days',id),{...d,updatedAt:serverTimestamp()});
 for(const {id,...p} of addedPlans)batch.set(doc(root,'plans',id),{...p,updatedBy:user.uid,updatedAt:serverTimestamp()});
 await batch.commit();
 }else{if(mode==='replace')download(JSON.stringify(old,null,2),`覆蓋前備份_${safeName(old.title)}.json`);const next={title,destination,days,plans};localStorage.setItem(KEY_DEMO,JSON.stringify(next));state=next;render();}
 pendingImport=null;closeModal();toast(`匯入完成：${addedPlans.length} 筆行程`);
 }catch(e){fail(e,'匯入失敗');}finally{importing=false;buttons.forEach(b=>b.disabled=false);}
}
function joinInviteModal(){
 modal('重新加入朋友的旅程',`<p class="helper">如果 LINE、Safari 看得到旅程，但主畫面 APP 沒有行程，請從 LINE 聊天室複製朋友傳來的<strong>完整共編邀請連結</strong>，貼到下面重新加入。不同瀏覽器會使用不同的匿名身分，但雲端行程不會消失。</p><form id="joinForm" class="fields"><div class="field"><label for="fInvite">完整共編邀請網址</label><textarea id="fInvite" required rows="4" placeholder="https://你的網站.pages.dev/#join=...&amp;cfg=..."></textarea></div>${buttons('在目前的 APP 重新加入旅程')}</form><p class="linknote">請勿貼網站首頁網址，必須包含 <code>#join=</code>。共編邀請連結具有編輯權限，請只分享給信任的人。</p>`);
}
function joinLinkFromInput(raw){
 let url;
 try{url=new URL(raw.trim());}catch{throw Error('請貼上完整的共編邀請網址');}
 if((url.origin!==location.origin && url.origin!=='https://meek-speculoos-33d782.netlify.app') || !new URLSearchParams(url.hash.replace(/^#/, '')).get('join')){
  throw Error('邀請網址必須是目前網站的連結，且包含 #join= 邀請資訊');
 }
 // 舊版 #join 邀請連結也可改由系統瀏覽器開啟。
 url.searchParams.set('openExternalBrowser','1');
 return location.origin+location.pathname+url.search+url.hash;
}
function settingsModal(){modal('設定與備份',`<div class="actions-menu"><button class="action-row" data-action="join-invite"><span class="lead">🔗</span><span>使用共編連結重新加入<small>LINE、Safari、桌面 APP 行程沒出現時使用</small></span></button><button class="action-row" data-action="export"><span class="lead">💾</span><span>匯出備份<small>儲存目前旅程的日期、地點和行程</small></span></button><button class="action-row" data-action="import"><span class="lead">📂</span><span>匯入舊版／JSON 備份<small>可選覆蓋、合併或建立新旅程</small></span></button><button class="action-row" data-action="copy-text"><span class="lead">📋</span><span>複製文字行程<small>可貼到 LINE 群組</small></span></button><button class="action-row" data-action="print"><span class="lead">🖨️</span><span>列印或儲存 PDF<small>整理成紙本行程</small></span></button>${!connected?'<button class="action-row" data-action="setup"><span class="lead">☁️</span><span>啟用 Firebase 雲端共編<small>讓朋友一起修改行程</small></span></button>':''}</div><p class="hint" style="margin-top:18px;line-height:1.9">${connected?'目前連線到 '+esc(config.projectId)+'。任何已加入成員可修改本旅程。匿名身分儲存在目前瀏覽器；換瀏覽器或清除網站資料後，請使用有效的邀請連結重新加入。':'這是本機預覽，尚未啟用朋友即時同步。'}</p>`);}

// Atomic reorder: update the optional sortOrder field in all affected documents of the day.
async function setDayOrder(dayId,ids){
 const current=plansFor(dayId).map(x=>x.id);
 if(ids.length!==current.length || ids.some(id=>!current.includes(id)))throw Error('行程已被朋友更新，請重新排序');
 if(ids.every((id,i)=>id===current[i]) && hasManualOrder(dayId))return;
 const old=state.plans.map(p=>({id:p.id,order:p.sortOrder}));
 ids.forEach((id,i)=>{const p=state.plans.find(x=>x.id===id);if(p)p.sortOrder=(i+1)*1024;});
 render();
 try{
  if(connected){
   const batch=writeBatch(db);
   ids.forEach((id,i)=>batch.update(doc(db,'trips',currentTripId,'plans',id),{sortOrder:(i+1)*1024,updatedBy:user.uid,updatedAt:serverTimestamp()}));
   await batch.commit();
  }else saveDemo();
  toast('排序已儲存'+(connected?'，朋友也會同步看見':''));
 }catch(e){
  for(const prev of old){const row=state.plans.find(p=>p.id===prev.id);if(!row)continue;if(prev.order===undefined)delete row.sortOrder;else row.sortOrder=prev.order;}
  render();
  if(e?.code==='permission-denied')toast('排序無法儲存：請先發布 ZIP 內 V2.4 Firebase 安全規則');
  else fail(e,'排序儲存失敗');
 }
}
async function resetDayOrder(dayId){
 if(!hasManualOrder(dayId))return;
 if(!confirm('恢復這一天依照時間排序？所有朋友會看到相同順序。'))return;
 const previous=state.plans.filter(p=>p.dayId===dayId).map(p=>({id:p.id,order:p.sortOrder}));
 for(const p of state.plans.filter(p=>p.dayId===dayId))delete p.sortOrder;
 render();
 try{
  if(connected){const batch=writeBatch(db);for(const p of previous)if(p.order!==undefined)batch.update(doc(db,'trips',currentTripId,'plans',p.id),{sortOrder:deleteField(),updatedBy:user.uid,updatedAt:serverTimestamp()});await batch.commit();}
  else saveDemo();
  toast('已恢復依照時間排列');
 }catch(e){for(const prev of previous){const p=state.plans.find(x=>x.id===prev.id);if(p && prev.order!==undefined)p.sortOrder=prev.order;}render();fail(e,'恢復排序失敗');}
}
function routeModal(dayId,mode='driving'){
 const d=state.days.find(d=>d.id===dayId);if(!d)return;
 const routes=routeParts(dayId),places=plansFor(dayId).filter(p=>p.place?.trim());
 if(!routes.length){toast('這天還沒有可導航的地點');return;}
 const options=[['driving','🚗 開車'],['walking','🚶 步行'],['transit','🚆 大眾運輸']];
 const label=d.title||niceDate(d.date);
 const cards=routes.map((part,i)=>{
  const url=mapRoute(part,mode);
  if(url.length>2048)return `<div class="route-block"><strong>第 ${i+1} 段網址過長</strong><p>請分別點景點的「導航前往」</p></div>`;
  return `<div class="route-block"><div class="route-block-title">${routes.length>1?'第 '+(i+1)+' 段':'今日地點'} · ${part.length} 站</div><div class="route-stops">${part.map((v,j)=>`<span>${j+1}. ${esc(v)}</span>`).join('')}</div><a class="btn primary route-go" href="${esc(url)}" target="_blank" rel="noopener noreferrer">🗺️ 在 Google Maps 開啟${routes.length>1?'第 '+(i+1)+' 段':''} ↗</a></div>`;
 }).join('');
 modal('🗺️ '+label+' · 導航',`<p class="helper">按照目前行程排序的先後順序，開啟 Google Maps 路線（${places.length} 個有地點的行程）。路線時間與交通狀況由 Google Maps 計算。</p><div class="mode-choices">${options.map(([k,v])=>`<button class="mode-choice ${k===mode?'chosen':''}" type="button" data-action="route-mode" data-id="${esc(dayId)}" data-mode="${k}" aria-pressed="${k===mode}">${v}</button>`).join('')}</div>${cards}${routes.length>1?'<p class="route-help">手機版 Google Maps 每段最多安排 5 個地點（含起點與終點）；多站行程自動分段，前段最後一站會接續到下一段。</p>':''}<p class="route-help">地點使用你輸入的文字搜尋，導航前請確認 Google Maps 辨識的景點正確。只填寫行程名稱而沒有地點的不會加入導航。</p>`);
}
async function movePlan(id,delta){
 const p=state.plans.find(x=>x.id===id);if(!p)return;
 const ids=plansFor(p.dayId).map(x=>x.id),i=ids.indexOf(id),to=i+delta;
 if(to<0||to>=ids.length)return;
 [ids[i],ids[to]]=[ids[to],ids[i]];
 await setDayOrder(p.dayId,ids);
}
// Pointer Events work on iPhone Safari: touching the grip does not scroll the page.
// Drag only within the same date and expose ↑/↓ controls as an accessible alternative.
function beginPointerDrag(e){
 if(e.type!=='pointerdown'||(!e.isPrimary&&e.pointerType!=='mouse')||e.button!==0||dragState)return;
 const grip=e.target.closest('[data-grip]');if(!grip||$('modalOverlay').classList.contains('active'))return;
 const card=grip.closest('.timeline-plan'),list=card?.closest('[data-sort-day]');if(!card||!list)return;
 e.preventDefault();
 const rect=card.getBoundingClientRect();
 dragState={pointerId:e.pointerId,grip,card,list,dayId:list.dataset.sortDay,tripId:currentTripId,startY:e.clientY,offset:e.clientY-rect.top,moved:false};
 card.classList.add('drag-current');list.classList.add('is-sorting');
 try{grip.setPointerCapture(e.pointerId);}catch{}
}
function movePointerDrag(e){
 if(!dragState || dragState.pointerId!==e.pointerId)return;
 e.preventDefault();
 const d=dragState;
 if(Math.abs(e.clientY-d.startY)>6)d.moved=true;
 if(!d.moved)return;
 const items=[...d.list.querySelectorAll('.timeline-plan')].filter(x=>x!==d.card);
 // Position comparator uses the middle of each item to find the insertion point.
 const target=items.find(node=>e.clientY<node.getBoundingClientRect().top+node.getBoundingClientRect().height/2);
 if(target)d.list.insertBefore(d.card,target);
 else d.list.appendChild(d.card);
}
function finishPointerDrag(e){
 if(!dragState || (e.pointerId!==undefined && dragState.pointerId!==e.pointerId))return;
 const d=dragState;dragState=null;
 try{d.grip.releasePointerCapture(d.pointerId);}catch{}
 d.card.classList.remove('drag-current');d.list.classList.remove('is-sorting');
 const newIds=[...d.list.querySelectorAll('.timeline-plan')].map(n=>n.dataset.planId);
 pendingRerender=false;
 if(d.tripId===currentTripId&&d.moved){setDayOrder(d.dayId,newIds).catch(e=>fail(e,'排序失敗'));}
 else render();
}
document.addEventListener('pointerdown',beginPointerDrag);
document.addEventListener('pointermove',movePointerDrag,{passive:false});
document.addEventListener('pointerup',finishPointerDrag);
document.addEventListener('pointercancel',finishPointerDrag);


const localLedger=()=>readJson('travel-journal-expenses-v3',[]);
const expenseRows=()=>connected?ledger:localLedger();
const money=n=>new Intl.NumberFormat('zh-TW',{maximumFractionDigits:2}).format(n/100);
const cats=['餐飲','住宿','交通','門票','購物','其他','結清轉帳'];
function balances(rows){const b={};for(const r of rows){b[r.payer]=(b[r.payer]||0)+r.total;for(const x of r.shares)b[x.name]=(b[x.name]||0)-x.cents;}return b;}
function ledgerModal(){if(connected&&!ledgerReady){toast('分帳尚未載入，請確認新版 Firebase 規則');return;}const rows=expenseRows(),b=balances(rows),deb=Object.entries(b).filter(x=>x[1]<0).map(([n,v])=>[n,-v]),cred=Object.entries(b).filter(x=>x[1]>0),settle=[];let i=0,j=0;while(i<deb.length&&j<cred.length){let n=Math.min(deb[i][1],cred[j][1]);settle.push(`${deb[i][0]} → ${cred[j][0]}：NT$ ${money(n)}`);deb[i][1]-=n;cred[j][1]-=n;if(!deb[i][1])i++;if(!cred[j][1])j++;}const total=rows.filter(r=>r.category!=='結清轉帳').reduce((n,r)=>n+r.total,0);modal('旅遊分帳',`<div id="ledgerView"><div class="stat"><div class="amount">NT$ ${money(total)}</div><div class="caption">旅費總額（不含結清轉帳）</div></div><p class="helper">${connected?'雲端即時同步':'本機記帳'} · 正數為應收，負數為應付</p>${Object.entries(b).map(([n,v])=>`<p>${esc(n)}：NT$ ${money(v)}</p>`).join('')}<h3>結算建議</h3>${settle.length?settle.map(x=>`<p>${esc(x)}</p>`).join(''):'<p>目前無待結清款項</p>'}<button class="btn primary" data-action="expense-new">＋ 新增支出／結清</button> <button class="btn" data-action="expense-export">匯出分帳 JSON</button><h3>消費明細</h3>${[...rows].sort((a,b)=>b.date.localeCompare(a.date)).map(r=>`<div class="plan"><div><strong>${esc(r.title)}</strong><p>${esc(r.date)} · ${esc(r.category)} · ${esc(r.payer)} 付款</p><p>${esc(r.currency)} ${esc(r.amount)} × ${esc(r.rate)} = NT$ ${money(r.total)}</p><small>${r.shares.map(x=>esc(x.name)+': '+money(x.cents)).join('／')}</small></div><button class="btn" data-action="expense-edit" data-id="${esc(r.id)}">編輯</button></div>`).join('')||'<p>尚無支出</p>'}</div>`);}
function expenseForm(id){const r=expenseRows().find(x=>x.id===id);const names=Object.keys(balances(expenseRows()));modal(r?'編輯支出':'新增支出／結清',`<form id="expenseForm" class="fields" data-id="${esc(id||'')}"><label>名稱<input id="exTitle" required maxlength="100" value="${esc(r?.title||'')}"></label><label>日期<input id="exDate" type="date" required value="${esc(r?.date||new Date().toLocaleDateString('sv-SE'))}"></label><label>分類<select id="exCat">${cats.map(c=>`<option ${r?.category===c?'selected':''}>${c}</option>`).join('')}</select></label><label>付款人（固定使用相同姓名）<input id="exPayer" required maxlength="40" value="${esc(r?.payer||names[0]||'')}"></label><label>幣別<select id="exCurrency">${['TWD','JPY','KRW','USD','EUR','HKD','THB','CNY','AUD','SGD','GBP'].map(c=>`<option ${r?.currency===c?'selected':''}>${c}</option>`).join('')}</select></label><label>原幣金額<input id="exAmount" type="number" min="0.01" step="any" required value="${esc(r?.amount||'')}"></label><label>每 1 原幣折合台幣（手動輸入）<input id="exRate" type="number" min="0.000001" step="any" required value="${esc(r?.rate||1)}"></label><label>分帳方式<select id="exMode"><option value="equal">平均分帳／個人支出</option><option value="custom" ${r?'selected':''}>指定台幣金額</option></select></label><label>分攤人（每行一人；指定金額時填 姓名:台幣金額）<textarea id="exNames" required rows="4">${esc(r?r.shares.map(x=>x.name+':'+x.cents/100).join('\n'):names.join('\n'))}</textarea></label><p class="hint">個人支出只填付款人；結清轉帳請選「結清轉帳」，付款人填實際轉出者，分攤人只填收款者。台幣匯率固定為 1。</p>${buttons()}${r?`<button type="button" class="btn" data-action="expense-delete" data-id="${esc(id)}">刪除支出</button>`:''}</form>`);}
async function saveExpense(f){const val=id=>$(id).value.trim(),payer=val('exPayer'),currency=val('exCurrency'),amount=Number(val('exAmount')),rate=currency==='TWD'?1:Number(val('exRate')),total=Math.round(amount*rate*100),custom=val('exMode')==='custom',lines=val('exNames').split(/\n/).map(x=>x.trim()).filter(Boolean);if(!payer||!val('exTitle')||!Number.isSafeInteger(total)||total<=0||total>100000000000||!lines.length||lines.length>30)throw Error('請確認金額及分攤人');const shares=lines.map((x,i)=>{const [name,v]=x.split(':');return {name:name.trim(),cents:custom?Math.round(Number(v)*100):Math.floor(total/lines.length)+(i<total%lines.length?1:0)};});if(shares.some(x=>!x.name||x.name.length>40||!Number.isSafeInteger(x.cents)||x.cents<0)||new Set(shares.map(x=>x.name)).size!==shares.length||shares.reduce((n,x)=>n+x.cents,0)!==total)throw Error('姓名不得重複，指定金額合計須等於台幣總額');const id=f.dataset.id||uid(),r={title:val('exTitle'),date:val('exDate'),category:val('exCat'),payer,currency,amount,rate,total,shares};if(r.category==='結清轉帳'&&(shares.length!==1||shares[0].name===payer))throw Error('結清轉帳須指定一位不同的收款人');if(connected){if(!currentTripId||!ledgerReady)throw Error('旅程尚未載入');await setDoc(doc(db,'trips',currentTripId,'expenses',id),r);ledger=[...ledger.filter(x=>x.id!==id),{id,...r}];}else localStorage.setItem('travel-journal-expenses-v3',JSON.stringify([...localLedger().filter(x=>x.id!==id),{id,...r}]));ledgerModal();toast('已儲存分帳');}
async function expenseDelete(id){if(!confirm('確定刪除此筆支出？'))return;if(connected){await deleteDoc(doc(db,'trips',currentTripId,'expenses',id));ledger=ledger.filter(x=>x.id!==id);}else localStorage.setItem('travel-journal-expenses-v3',JSON.stringify(localLedger().filter(x=>x.id!==id)));ledgerModal();}

async function handleClick(e){const t=e.target.closest('[data-action],[data-jump]');if(!t)return;if(t.dataset.jump){$('day-'+t.dataset.jump)?.scrollIntoView({behavior:'smooth',block:'start'});return;}const {action,id}=t.dataset;
 switch(action){case 'ledger':ledgerModal();break;case 'expense-new':expenseForm();break;case 'expense-edit':expenseForm(id);break;case 'expense-export':download(JSON.stringify(expenseRows(),null,2),'旅遊分帳.json');break;case 'expense-delete':try{await expenseDelete(id)}catch(e){fail(e)}break;case 'close':closeModal();break;case 'new-date':dateModal();break;case 'new-plan':planModal(null,id||null);break;case 'edit-date':dateModal(id);break;case 'edit-plan':planModal(id);break;case 'delete-plan':await deletePlan(id);break;case 'delete-date':await deleteDate(id);break;case 'make-invite':await createInvite();break;case 'copy-invite':await copyText($('shareUrl')?.value||'');break;case 'native-share':await nativeShare();break;case 'export':exportBackup();break;case 'import':$('importInput').click();break;case 'import-replace':await applyImport('replace');break;case 'import-merge':await applyImport('merge');break;case 'import-new':await applyImport('new');break;case 'copy-text':await copyText(copyItinerary());break;case 'print':closeModal();window.print();break;case 'setup':setupModal();break;case 'join-invite':joinInviteModal();break;case 'toggle-sort':if(sortExpanded.has(id))sortExpanded.delete(id);else sortExpanded.add(id);render();break;case 'move-up':await movePlan(id,-1);break;case 'move-down':await movePlan(id,1);break;case 'reset-sort':await resetDayOrder(id);break;case 'open-route':routeModal(id);break;case 'route-mode':routeModal(id,t.dataset.mode||'driving');break;}
}
async function handleSubmit(e){const f=e.target;if(f.id==='expenseForm'){e.preventDefault();const b=f.querySelector('[type=submit]');if(b.disabled)return;b.disabled=true;try{await saveExpense(f)}catch(e){fail(e)}finally{b.disabled=false}return;}if(!['configForm','tripForm','dayForm','planForm','joinForm'].includes(f.id))return;e.preventDefault();const saveButton=f.querySelector('button[type="submit"]');if(saveButton?.disabled)return;if(saveButton)saveButton.disabled=true;
 try{if(f.id==='joinForm'){
  const newUrl=joinLinkFromInput($('fInvite').value);
  window.location.assign(newUrl);
  return;
 }
 if(f.id==='configForm'){const c=parseConfig($('fConfig').value.trim());if(connected){localStorage.setItem(KEY_CONFIG,JSON.stringify(c));alert('設定已更新，頁面將重新載入');location.reload();return;}await connect(c);return;}
 if(f.id==='tripForm'){const title=$('fTitle').value.trim(),dest=$('fDest').value.trim();if(!title)throw Error('請輸入旅程名稱');if(f.dataset.create==='1'){if(!connected)throw Error('請先連結雲端');await createTrip(title,dest);}else await persistTrip(title,dest);closeModal();toast('旅程已儲存');}
 if(f.id==='dayForm'){const date=$('fDate').value,title=$('fDayTitle').value.trim(),id=f.dataset.id;if(!/^\d{4}-\d{2}-\d{2}$/.test(date))throw Error('請選擇正確日期');if(state.days.some(x=>x.date===date&&x.id!==id))throw Error('這個日期已經新增過');await persistDate(id,date,title);closeModal();toast('日期已儲存');}
 if(f.id==='planForm'){const title=$('fPlanTitle').value.trim(),dayId=$('fPlanDay').value;if(!title)throw Error('請輸入行程名稱');if(!state.days.some(x=>x.id===dayId))throw Error('這個日期已不存在');await persistPlan(f.dataset.id,{dayId,title,time:$('fTime').value,category:$('fCategory').value,place:$('fPlace').value.trim(),note:$('fNote').value.trim()});closeModal();toast('行程已儲存，朋友也能看見');}
 }catch(err){fail(err,'儲存失敗');}finally{if(saveButton?.isConnected)saveButton.disabled=false;}
}
$('noticeAction').addEventListener('click',()=>connected?shareModal():setupModal());$('shareBtn').addEventListener('click',shareModal);$('moreBtn').addEventListener('click',settingsModal);$('editTripBtn').addEventListener('click',()=>tripModal());
$('addDateDesktop').addEventListener('click',()=>dateModal());$('addDateMobile').addEventListener('click',()=>dateModal());$('addPlanDesktop').addEventListener('click',()=>planModal());$('addPlanMobile').addEventListener('click',()=>planModal());
$('newTripBtn').addEventListener('click',()=>tripModal(true));$('createFirstTrip').addEventListener('click',()=>tripModal(true));$('tripSelect').addEventListener('change',e=>selectTrip(e.target.value));
$('closeModal').addEventListener('click',closeModal);$('modalOverlay').addEventListener('click',e=>{if(e.target.id==='modalOverlay')closeModal();});document.addEventListener('keydown',e=>{if(e.key==='Escape')closeModal();});document.addEventListener('click',handleClick);document.addEventListener('submit',handleSubmit);
$('importInput').addEventListener('change',e=>{importBackup(e.target.files?.[0]);e.target.value='';});
const hash=hashJoin();let loadedConfig=readJson(KEY_CONFIG,null);
if(hash.config){try{loadedConfig=parseConfig(JSON.stringify(decodeConfig(hash.config)));}catch(e){fail(e,'無法讀取邀請連結');}}
// 首次打開主畫面 Web App 時，localStorage 不會從 Safari 複製。
// 如果 URL 已無 #join，改用安裝瞬間複製過來的短期 Cookie 還原邀請。
if(!loadedConfig && !hash.code){
 const stored=readInstallHandoff();
 if(stored){
  try{
   loadedConfig=parseConfig(JSON.stringify(decodeConfig(stored.cfg)));
   cookieHandoff=stored;
  }catch(e){console.warn('主畫面還原邀請資料失敗',e);}
 }
}
renderMode();
if(loadedConfig)connect(loadedConfig);

if('serviceWorker' in navigator && location.protocol==='https:') {
 window.addEventListener('load',()=>navigator.serviceWorker.register('./sw.js').catch(()=>{}));
}
