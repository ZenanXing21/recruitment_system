export async function openMembers(request) {
  const dialog=document.createElement('dialog');
  dialog.className='roster-dialog';
  dialog.setAttribute('aria-labelledby','member-heading');
  dialog.innerHTML=`
    <header><h2 id="member-heading">人员管理</h2><button class="btn secondary" data-close>关闭</button></header>
    <div class="directory-action"><button class="btn primary" data-sync disabled>同步培训宝全员</button>
      <span data-source>正在检查通讯录配置…</span></div>
    <details>
      <summary>导入培训宝名单</summary>
      <p>选择 UTF-8 CSV，或粘贴带表头的 Excel 数据。必填两列为学员 ID、姓名。可选列为根企业ID。</p>
      <p>按学员 ID 新增或更新姓名。名单缺席人员保留，权限由 HR 单独设置。</p>
      <input type="file" accept=".csv,.tsv" aria-label="选择名单">
      <textarea rows="4" aria-label="名单内容" placeholder="学员ID,姓名,根企业ID"></textarea>
      <button class="btn primary" data-import disabled>导入名单</button>
    </details>
    <p role="status"></p>
    <input type="search" placeholder="搜索姓名或学员 ID" aria-label="搜索成员">
    <div class="roster-list"><table><thead><tr><th>姓名</th><th>学员 ID</th><th>身份</th><th>操作</th></tr></thead><tbody></tbody></table></div>
    <footer><button class="btn secondary" data-prev>上一页</button><span></span><button class="btn secondary" data-next>下一页</button></footer>`;
  document.body.append(dialog);
  const find=selector=>dialog.querySelector(selector);
  const status=find('[role=status]'), search=find('[type=search]'), text=find('textarea');
  let members=[], company, self, syncAvailable, page=0, busy=false;
  find('[data-close]').onclick=()=>dialog.close();
  dialog.onclose=()=>dialog.remove();
  dialog.showModal();

  function draw(){
    const term=search.value.trim().toLowerCase();
    const rows=members.filter(m=>m.name.toLowerCase().includes(term)||m.student_id.includes(term));
    const pages=Math.max(1,Math.ceil(rows.length/30));
    page=Math.min(page,pages-1);
    find('footer span').textContent=rows.length+' 人 · '+(page+1)+' / '+pages+' 页';
    find('[data-prev]').disabled=page===0;
    find('[data-next]').disabled=page===pages-1;
    const body=find('tbody');
    body.replaceChildren();
    for(const m of rows.slice(page*30,page*30+30)){
      const row=body.insertRow();
      row.insertCell().textContent=m.name;
      row.insertCell().textContent=m.student_id;
      const role=row.insertCell(), action=row.insertCell();
      if(!m.user_enabled){role.textContent='已停用';continue;}
      if(!m.verified){role.textContent='待首次登录';continue;}
      const current=m.member_enabled?m.role:'candidate';
      role.textContent={hr:'HR',interviewer:'面试官',candidate:'面试者'}[current];
      if(m.id===self){action.textContent='当前账号';continue;}
      function addButton(label,role,operation){
        const button=document.createElement('button');
        button.className='btn secondary';
        button.textContent=label;
        button.disabled=busy;
        button.onclick=()=>{
          const hint=operation==='remove'?'重新登录后将以面试者身份进入。':
            role==='hr'?'将获得全部招聘数据和人员授权权限，替换现有角色。':'将可查看分配给自己的面试资料。';
          if(confirm('确认对 '+m.name+'（'+m.student_id+'）执行「'+label+'」？'+hint)){
            update('/role',{id:m.id,action:operation,role},'权限已更新，请该成员重新登录。');
          }
        };
        action.append(button);
      }
      if(current==='candidate')addButton('授权面试官','interviewer','grant');
      if(current!=='hr')addButton('授权 HR','hr','grant');
      if(current!=='candidate')addButton('撤销'+role.textContent+'权限',current,'remove');
    }
  }

  async function update(path='',payload,message=''){
    if(busy)return;
    busy=true;
    find('[data-import]').disabled=true;
    find('[data-sync]').disabled=true;
    status.textContent='正在处理…';
    draw();
    try{
      if(path){
        const result=await request('/api/members'+path,{
          method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)
        });
        if(path==='/import'||path==='/sync'){
          message='新增 '+result.added+' 人，更新 '+result.updated+' 人，已有 '+result.unchanged+' 人。';
          text.value='';
          find('[type=file]').value='';
          find('details').open=false;
          search.value='';
          page=0;
        }
      }
      const data=await request('/api/members');
      members=data.members;
      company=data.company;
      self=data.self;
      syncAvailable=data.syncAvailable;
      find('[data-source]').textContent=syncAvailable?'可拉取尚未登录的成员':'未配置通讯录接口，可先导入名单';
      find('h2').textContent='人员管理 · 企业 '+company;
      status.textContent=message||'普通成员登录后自动成为面试者。HR 可另外授予管理或面试官权限。';
    }catch(error){status.textContent=error.message;}
    finally{
      busy=false;
      find('[data-import]').disabled=!company;
      find('[data-sync]').disabled=!syncAvailable;
      draw();
    }
  }
  find('[data-sync]').onclick=()=>{
    if(confirm('同步企业 '+company+' 全部成员？将按学员 ID 新增成员或更新姓名，保留现有权限。'))update('/sync',{});
  };
  search.oninput=()=>{page=0;draw();};
  find('[data-prev]').onclick=()=>{page--;draw();};
  find('[data-next]').onclick=()=>{page++;draw();};
  find('[type=file]').onchange=async event=>{
    const file=event.target.files[0];
    text.value='';
    if(!file)return;
    if(file.size>8*1024*1024){status.textContent='文件超过 8 MB，请分批导入。';return;}
    try{text.value=await file.text();}
    catch{status.textContent='读取失败，请重新选择文件。';}
  };
  find('[data-import]').onclick=()=>{
    if(text.value.trim() && confirm('确认将名单导入企业 '+company+'？同学员 ID 的姓名会更新。')){
      update('/import',{company,text:text.value});
    }
  };
  await update();
}
