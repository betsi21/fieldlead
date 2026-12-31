
(() => {
 const KEY='fieldlead.crm.v1';
 let leads=loadLeads(), lastReport='';
 const $=id=>document.getElementById(id);
 const today=()=>{const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`};
 $('reportDate').value=today();
 function loadLeads(){try{const v=JSON.parse(localStorage.getItem(KEY)||'[]');return Array.isArray(v)?v:[]}catch(e){return []}}
 function save(){localStorage.setItem(KEY,JSON.stringify(leads));render()}
 function esc(v=''){return String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
 function dateValue(v){if(!v)return null;const d=new Date(v);return isNaN(d)?null:d}
 function dateLabel(v){const d=dateValue(v);return d?d.toLocaleString([], {month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):'Not set'}
 function dueState(v){const d=dateValue(v);if(!d)return '';const now=new Date();const start=new Date(now.getFullYear(),now.getMonth(),now.getDate());const end=new Date(start);end.setDate(end.getDate()+1);if(d<start)return 'overdue';if(d<end)return 'due';return ''}
 let toastTimer;
 function toast(msg,action){const t=$('toast');t.innerHTML=esc(msg)+(action?` <button type="button" id="toastAction">${esc(action.label)}</button>`:'');t.classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>t.classList.remove('show'),action?6000:2200);const b=$('toastAction');if(b)b.onclick=()=>{action.fn();t.classList.remove('show')}}
 function sorted(arr){return [...arr].sort((a,b)=>{const p={High:0,Medium:1,Low:2};const diff=(p[a.priority]??1)-(p[b.priority]??1);if(diff)return diff;const ad=dateValue(a.followUp)?.getTime()??Infinity,bd=dateValue(b.followUp)?.getTime()??Infinity;return ad-bd})}
 let currentPage=1;
 const PAGE_SIZE=10;
 function render(){
  $('statTotal').textContent=leads.length;
  $('statHigh').textContent=leads.filter(x=>x.priority==='High').length;
  $('statInterested').textContent=leads.filter(x=>x.interest==='Interested').length;
  const q=$('search').value.trim().toLowerCase(), fp=$('filterPriority').value, fi=$('filterInterest').value, fs=$('filterStep').value;
  const filtered=sorted(leads.filter(x=>(!q||[x.building,x.contact,x.area].some(v=>(v||'').toLowerCase().includes(q)))&&(!fp||x.priority===fp)&&(!fi||x.interest===fi)&&(!fs||x.nextStep===fs)));
  const pageCount=Math.max(1,Math.ceil(filtered.length/PAGE_SIZE));
  currentPage=Math.min(currentPage,pageCount);
  const start=(currentPage-1)*PAGE_SIZE;
  const visible=filtered.slice(start,start+PAGE_SIZE);
  const body=$('leadTableBody');
  body.innerHTML=visible.length?visible.map(x=>{
   const state=dueState(x.followUp), priority=x.priority||'Medium';
   const follow=x.followUp?`<strong>${esc(dateLabel(x.followUp))}</strong><small class="${state==='overdue'?'late':state==='due'?'today':''}">${state==='overdue'?'Overdue':state==='due'?'Due today':'Scheduled'}</small>`:'<small>Not scheduled</small>';
   return `<tr class="${state==='overdue'?'row-overdue':state==='due'?'row-due':''}">
    <td><span class="priority-pill ${priority.toLowerCase()}">${esc(priority)}</span></td>
    <td class="building-cell">${esc(x.building||'Unnamed building')}</td>
    <td>${esc(x.buildingType||'—')}</td>
    <td>${esc(x.area||'—')}</td>
    <td>${esc(x.contact||'—')}${x.role?`<small style="display:block;color:#81909d;margin-top:2px">${esc(x.role)}</small>`:''}</td>
    <td class="followup-cell">${follow}</td>
    <td>${esc(x.nextStep||'—')}</td>
    <td>${esc(x.cardReceived||'—')}</td>
    <td>${esc(x.cardsGiven||'—')}</td>
    <td>${esc(x.interest||'—')}</td>
    <td><div class="table-actions"><a class="icon-btn" style="text-decoration:none" target="_blank" rel="noopener" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([x.building,x.area,'Addis Ababa'].filter(Boolean).join(' '))}">Map</a><button class="icon-btn" data-view="${esc(x.id)}">View</button><button class="icon-btn" data-edit="${esc(x.id)}">Edit</button><button class="icon-btn" data-delete="${esc(x.id)}">Delete</button></div></td>
   </tr>`;
  }).join(''):`<tr><td colspan="11" class="table-empty">${leads.length?'No matching leads. Try changing your search or filters.':'No leads yet. Add your first building visit to get started.'}</td></tr>`;
  $('pageInfo').textContent=filtered.length?`Showing ${start+1}–${Math.min(start+PAGE_SIZE,filtered.length)} of ${filtered.length} leads`:'Showing 0 leads';
  $('pageNumber').textContent=`Page ${currentPage} of ${pageCount}`;
  $('prevPage').disabled=currentPage===1;
  $('nextPage').disabled=currentPage===pageCount;
 }

 const fields=['building','area','buildingType','contact','role','phone','cardReceived','cardsGiven','existingSystem','interest','visitOutcome','visitOutcomeOther','priority','response','nextStep','followUp','notes'];
 function syncOutcomeField(){const other=$('visitOutcome').value==='Other';$('visitOutcomeOtherWrap').style.display=other?'':'none';$('visitOutcomeOther').required=other}
 function visitOutcomeText(x){return x.visitOutcome==='Other'&&x.visitOutcomeOther?`Other — ${x.visitOutcomeOther}`:(x.visitOutcome||'')}
 function setFieldsDisabled(d){$('leadForm').querySelectorAll('input,select,textarea').forEach(el=>el.disabled=d)}
 function fillForm(x){fields.forEach(k=>$(k).value=x[k]??'');syncOutcomeField()}
 function openForm(id){$('leadForm').reset();syncOutcomeField();setFieldsDisabled(false);$('saveLead').style.display='';$('editFromView').style.display='none';$('leadId').value='';$('priority').value='Medium';$('modalTitle').textContent='Add lead';if(id){const x=leads.find(v=>v.id===id);if(!x)return;$('leadId').value=id;$('modalTitle').textContent='Edit lead';fillForm(x)}$('leadModal').classList.remove('hidden');setTimeout(()=>$('building').focus(),50)}
 function openView(id){const x=leads.find(v=>v.id===id);if(!x)return;$('leadForm').reset();setFieldsDisabled(true);$('saveLead').style.display='none';$('editFromView').style.display='';$('editFromView').onclick=()=>openForm(id);$('leadId').value=id;$('modalTitle').textContent=x.building||'Lead details';fillForm(x);$('leadModal').classList.remove('hidden')}
 function closeForm(){$('leadModal').classList.add('hidden')}
 ['addBtn','addBtn2'].forEach(id=>$(id).addEventListener('click',()=>openForm()));
 $('closeModal').onclick=$('cancelForm').onclick=closeForm;
 $('leadModal').addEventListener('click',e=>{if(e.target===$('leadModal'))closeForm()});
 $('visitOutcome').addEventListener('change',syncOutcomeField);
 $('leadForm').addEventListener('submit',e=>{e.preventDefault();if($('visitOutcome').value==='Other'&&!$('visitOutcomeOther').value.trim()){$('visitOutcomeOther').focus();toast('Describe the outcome for "Other".');return}const id=$('leadId').value||('lead_'+Date.now()+'_'+Math.random().toString(36).slice(2,7));const obj={id,createdAt:leads.find(x=>x.id===id)?.createdAt||new Date().toISOString(),updatedAt:new Date().toISOString()};fields.forEach(k=>obj[k]=$(k).value.trim());if(!obj.building){$('building').focus();return}const i=leads.findIndex(x=>x.id===id);if(i>=0)leads[i]=obj;else leads.push(obj);save();closeForm();toast(i>=0?'Lead updated':'Lead saved')});
 $('leadListWrap').addEventListener('click',e=>{const edit=e.target.closest('[data-edit]'),view=e.target.closest('[data-view]'),del=e.target.closest('[data-delete]');if(view)openView(view.dataset.view);if(edit)openForm(edit.dataset.edit);if(del){const x=leads.find(v=>v.id===del.dataset.delete);if(x&&confirm(`Delete "${x.building}"?`)){const i=leads.indexOf(x);leads.splice(i,1);save();toast('Lead deleted',{label:'Undo',fn:()=>{leads.splice(Math.min(i,leads.length),0,x);save();toast('Lead restored')}})}}});
 ['search','filterPriority','filterInterest','filterStep'].forEach(id=>$(id).addEventListener(id==='search'?'input':'change',()=>{currentPage=1;render()}));
 $('prevPage').onclick=()=>{if(currentPage>1){currentPage--;render()}};
 $('nextPage').onclick=()=>{currentPage++;render()};
 $('exportBtn').onclick=()=>{const blob=new Blob([JSON.stringify({app:"Betsy's CRM",version:1,exportedAt:new Date().toISOString(),leads},null,2)],{type:'application/json'});downloadBlob(blob,`betsycrm-backup-${today()}.json`);toast('Backup exported')};
 $('importBtn').onclick=()=>$('importFile').click();
 $('importFile').onchange=async e=>{const file=e.target.files[0];if(!file)return;try{const parsed=JSON.parse(await file.text());const incoming=Array.isArray(parsed)?parsed:parsed.leads;if(!Array.isArray(incoming)||incoming.some(x=>!x||typeof x!=='object'||!x.building))throw new Error('Invalid backup format');if(!confirm(`Import ${incoming.length} leads? Choose OK to replace your current records, or Cancel to keep them unchanged.`))return;leads=incoming.map(x=>({...x,id:x.id||('lead_'+Date.now()+'_'+Math.random().toString(36).slice(2,7))}));save();toast('Backup imported')}catch(err){alert('Could not import this file. Please select a valid Betsy\'s CRM JSON backup.')}finally{$('importFile').value=''}};
 function downloadBlob(blob,name){const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000)}
 function csvCell(value){const v=String(value??'');return '"'+v.replace(/"/g,'""')+'"'}
 function csvFile(rows){return '\ufeff'+rows.map(row=>row.map(csvCell).join(',')).join('\r\n')}
 const reportFields=[['Building name','building'],['Area / location','area'],['Building type','buildingType'],['Contact person','contact'],['Contact role','role'],['Phone','phone'],['Card received','cardReceived'],['Card given','cardsGiven'],['Existing system','existingSystem'],['Interest level','interest'],['Visit outcome','visitOutcome'],['Outcome details','visitOutcomeOther'],['Priority','priority'],['Their response','response'],['Next step','nextStep'],['Follow-up date and time','followUp'],['Notes','notes'],['Visit recorded at','createdAt']];
 function reportData(date){const localDay=v=>{const d=dateValue(v);return d?`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`:''};return leads.filter(x=>localDay(x.createdAt)===date).sort((a,b)=>{const p={High:0,Medium:1,Low:2};return (p[a.priority]??1)-(p[b.priority]??1)})}
 function reportText(date,day){const interested=day.filter(x=>x.interest==='Interested').length,maybe=day.filter(x=>x.interest==='Maybe').length,not=day.filter(x=>x.interest==='Not interested').length,high=day.filter(x=>x.priority==='High').length,follow=day.filter(x=>x.followUp).length;const oc={};day.forEach(x=>{const k=visitOutcomeText(x)||'Not recorded';oc[k]=(oc[k]||0)+1});return [`DAILY SALES ACTIVITY REPORT`,`Date: ${date}`,`Buildings visited: ${day.length}`,`Interested: ${interested} | Maybe: ${maybe} | Not interested: ${not}`,`High-priority prospects: ${high}`,`Follow-ups scheduled: ${follow}`,`Visit outcomes: ${Object.entries(oc).map(([k,v])=>`${k} (${v})`).join(' · ')}`,``, `NEXT ACTIONS`,...day.filter(x=>x.nextStep||x.followUp).map(x=>`${x.building}: ${x.nextStep||'Action not set'}${x.followUp?' — '+dateLabel(x.followUp):''}`)].join('\n')}
 function makeReport(date){
  const day=reportData(date),interested=day.filter(x=>x.interest==='Interested').length,maybe=day.filter(x=>x.interest==='Maybe').length,not=day.filter(x=>x.interest==='Not interested').length,high=day.filter(x=>x.priority==='High').length,scheduled=day.filter(x=>x.followUp).length;
  const pct=day.length?Math.round(interested/day.length*100):0;
  const details=day.length?`<div class="report-block"><h3>Visit register</h3><div class="table-wrap"><table class="report-table"><thead><tr><th>Building</th><th>Area</th><th>Type</th><th>Contact</th><th>Interest</th><th>Visit outcome</th><th>Priority</th><th>Existing system</th><th>Next step</th><th>Follow-up</th></tr></thead><tbody>${day.map(x=>`<tr><td><b>${esc(x.building)}</b></td><td>${esc(x.area||'—')}</td><td>${esc(x.buildingType||'—')}</td><td>${esc([x.contact,x.phone].filter(Boolean).join(' · ')||'—')}</td><td>${esc(x.interest||'Not recorded')}</td><td>${esc(visitOutcomeText(x)||'—')}</td><td>${esc(x.priority||'Medium')}</td><td>${esc(x.existingSystem||'—')}</td><td>${esc(x.nextStep||'—')}</td><td>${esc(x.followUp?dateLabel(x.followUp):'—')}</td></tr>`).join('')}</tbody></table></div></div>`:'<div class="empty"><strong>No visits recorded</strong>No leads were created on this date.</div>';
  const next=day.filter(x=>x.nextStep||x.followUp);
  const nextHtml=next.length?`<div class="report-block"><h3>Follow-up action register</h3><div class="table-wrap"><table class="report-table"><thead><tr><th>Building</th><th>Contact</th><th>Action</th><th>Due date</th><th>Priority</th></tr></thead><tbody>${next.map(x=>`<tr><td>${esc(x.building)}</td><td>${esc(x.contact||'—')}</td><td>${esc(x.nextStep||'Action not set')}</td><td>${esc(x.followUp?dateLabel(x.followUp):'Not scheduled')}</td><td>${esc(x.priority||'Medium')}</td></tr>`).join('')}</tbody></table></div></div>`:'';
  return `<div><div style="display:flex;justify-content:space-between;gap:10px;align-items:center;flex-wrap:wrap"><div><b style="font-size:15px">Daily Sales Activity</b><div style="color:#718091;font-size:11px">${esc(date)} · Addis Ababa field visits</div></div><span class="chip">${day.length} visits logged</span></div><div class="report-kpis"><div class="report-kpi"><span>Buildings visited</span><strong>${day.length}</strong></div><div class="report-kpi"><span>Interested</span><strong>${interested}</strong></div><div class="report-kpi"><span>High priority</span><strong>${high}</strong></div><div class="report-kpi"><span>Follow-ups set</span><strong>${scheduled}</strong></div></div><div class="dash-panel"><h3>Interest outcome</h3><div class="table-wrap"><table class="summary-table"><thead><tr><th>Outcome</th><th>Leads</th><th>Share of visits</th></tr></thead><tbody><tr><td>Interested</td><td class="num">${interested}</td><td class="num">${pct}%</td></tr><tr><td>Maybe</td><td class="num">${maybe}</td><td class="num">${day.length?Math.round(maybe/day.length*100):0}%</td></tr><tr><td>Not interested</td><td class="num">${not}</td><td class="num">${day.length?Math.round(not/day.length*100):0}%</td></tr><tr><td>Not recorded</td><td class="num">${day.filter(x=>!x.interest).length}</td><td class="num">${day.length?Math.round(day.filter(x=>!x.interest).length/day.length*100):0}%</td></tr></tbody></table></div></div>${details}${nextHtml}<div class="report-note">Reporting rule: a visit is attributed to the date its lead record was first created. Editing a lead later does not change its visit date. CSV exports contain the full recorded fields.</div></div>`;
 }
 $('generateReport').onclick=()=>{const date=$('reportDate').value||today(),day=reportData(date);lastReport=reportText(date,day);$('reportOutput').innerHTML=makeReport(date);$('copyReport').disabled=false;$('downloadDetailsCsv').disabled=false;$('downloadSummaryCsv').disabled=false;$('printReport').disabled=false};
 $('printReport').onclick=()=>{const date=$('reportDate').value||today(),w=window.open('','_blank');if(!w){toast('Popup blocked — allow popups to print the report.');return}w.document.write(`<!DOCTYPE html><html><head><title>Field Visit Report ${esc(date)}</title><link rel="stylesheet" href="css/style.css"><style>body{background:#fff}@media print{.app{padding:0}}</style></head><body><div class="app" style="max-width:960px">${makeReport(date)}</div><scr`+'ipt>window.onload=()=>window.print()<\/scr'+'ipt></body></html>');w.document.close()};
 $('copyReport').onclick=async()=>{try{await navigator.clipboard.writeText(lastReport);toast('Summary copied')}catch(e){const ta=document.createElement('textarea');ta.value=lastReport;document.body.appendChild(ta);ta.select();document.execCommand('copy');ta.remove();toast('Summary copied')}};
 $('downloadDetailsCsv').onclick=()=>{const date=$('reportDate').value||today(),day=reportData(date),rows=[reportFields.map(f=>f[0]),...day.map(x=>reportFields.map(f=>x[f[1]]||''))];downloadBlob(new Blob([csvFile(rows)],{type:'text/csv;charset=utf-8'}),`betsycrm-visits-${date}.csv`);toast('Visit register CSV downloaded')};
 $('downloadSummaryCsv').onclick=()=>{const date=$('reportDate').value||today(),day=reportData(date),rows=[['Report date','Metric','Value'],[date,'Buildings visited',day.length],...[['Interested',day.filter(x=>x.interest==='Interested').length],['Maybe',day.filter(x=>x.interest==='Maybe').length],['Not interested',day.filter(x=>x.interest==='Not interested').length],['Interest not recorded',day.filter(x=>!x.interest).length],['High priority',day.filter(x=>x.priority==='High').length],['Medium priority',day.filter(x=>x.priority==='Medium').length],['Low priority',day.filter(x=>x.priority==='Low').length],['Follow-ups scheduled',day.filter(x=>x.followUp).length],['Commercial buildings',day.filter(x=>x.buildingType==='Commercial').length],['Residential buildings',day.filter(x=>x.buildingType==='Residential').length],['Mixed-use buildings',day.filter(x=>x.buildingType==='Mixed').length]].map(([k,v])=>[date,k,v])];downloadBlob(new Blob([csvFile(rows)],{type:'text/csv;charset=utf-8'}),`betsycrm-summary-${date}.csv`);toast('Summary CSV downloaded')};
 render();
})();
