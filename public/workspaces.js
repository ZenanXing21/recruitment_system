const escape = value => String(value ?? '').replace(/[&<>"']/g, character =>
  ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[character]);
const interviewUrl = id => '/my-interviews?id=' + encodeURIComponent(id);

export function accountMenu(session) {
  if (!session?.loginAvailable || !session.user) return '';
  return `<div class="account-menu">
    <span>${escape(session.user.name)} <small>${session.user.role === 'hr' ? 'HR' : '业务面试官'}</small></span>
    ${session.user.role==='hr'?'<button class="btn secondary" type="button" data-members>人员管理</button>':''}
    <button class="btn secondary" type="button" data-logout>退出本系统</button>
    <span class="account-error" role="alert"></span>
  </div>`;
}

export function loginView(session, loadError) {
  const error = new URLSearchParams(location.search).get('error');
  const messages = {
    access:'此培训宝账号尚未获准访问，请联系公司负责人。',
    failed:'登录未完成，请重新发起培训宝登录。',
    unavailable:'暂时无法连接培训宝，请稍后重试。'
  };
  const notice = loadError || messages[error] || (!session?.loginAvailable ? '培训宝登录尚未配置。' : '');
  const target = location.pathname === '/login' ? '/' : location.pathname + location.search;
  return `<main class="login-page"><section class="login-panel panel">
    <img src="/favicon.svg" width="48" height="48" alt="">
    <h1>招聘管理工作台</h1>
    ${session?.mock ? '<p class="muted-text">本地模拟 · 虚构账号与数据</p>' : ''}
    ${notice ? `<p class="feedback error" role="alert">${escape(notice)}</p>` : ''}
    ${session?.loginAvailable ? `<a class="btn primary" href="/auth/login?return_to=${encodeURIComponent(target)}">培训宝登录 · SSO 单点登录</a>` : ''}
  </section></main>`;
}

function feedbackForm(id, feedback) {
  const selected = feedback?.conclusion ?? '待定';
  return `<form class="interviewer-form" data-review-interview="${Number(id)}"${feedback ? ` data-review-id="${Number(feedback.id)}"` : ''}>
    <label class="field"><span>评分（0–100）</span><input name="rating" type="number" required min="0" max="100" step="any" value="${escape(feedback?.rating)}"></label>
    <label class="field"><span>结论</span><select name="conclusion">${['通过','待定','不通过'].map(value =>
      `<option${value === selected ? ' selected' : ''}>${value}</option>`).join('')}</select></label>
    <label class="field full"><span>面试评价</span><textarea name="comment" required rows="4" maxlength="20000">${escape(feedback?.comment)}</textarea></label>
    <div class="row-actions"><button class="btn primary" type="submit">${feedback ? '保存修改' : '提交反馈'}</button><span class="account-error" role="alert"></span></div>
  </form>`;
}

function interviewDetail(item) {
  const skills = Array.isArray(item.skills) ? item.skills.filter(skill => typeof skill === 'string') : [];
  return `<section class="panel interviewer-detail">
    <h2>${escape(item.candidate_name)} · 第 ${Number(item.round)} 轮</h2>
    <dl class="interviewer-profile">
      <div><dt>应聘岗位</dt><dd>${escape(item.job_title)}</dd></div>
      ${item.education ? `<div><dt>教育背景</dt><dd>${escape(item.education)}</dd></div>` : ''}
      ${skills.length ? `<div><dt>技能</dt><dd>${escape(skills.join('、'))}</dd></div>` : ''}
    </dl>
    <h3>岗位 JD</h3><p class="text-display">${escape(item.jd || '暂无岗位说明')}</p>
    <h3>面试提纲</h3>
    ${item.questions.length ? `<ol>${item.questions.map(question => `<li>${escape(question)}</li>`).join('')}</ol>` : '<p class="muted-text">暂无关联提纲</p>'}
    <h3 id="review-heading" tabindex="-1">我的反馈</h3><p id="review-status" role="status"></p>
    ${item.feedback.length ? item.feedback.map(feedback => feedbackForm(item.id, feedback)).join('') : feedbackForm(item.id)}
  </section>`;
}

export function interviewerView(session, {rows, detail, detailError, loading}) {
  return `<header class="interviewer-header"><a class="brand" href="/my-interviews" data-nav>
    <img src="/favicon.svg" alt=""><strong>招聘管理</strong></a>${accountMenu(session)}</header>
    <main class="interviewer-workspace">
      <h1>我的面试</h1>
      ${loading ? '<p role="status">正在读取面试日程…</p>' : `
        <div class="interviewer-grid">
          <section class="panel interviewer-list" aria-label="已分配的面试">
            ${rows.length ? rows.map(item => `<a data-nav href="${interviewUrl(item.id)}"${detail?.id === item.id ? ' aria-current="page"' : ''}>
              <strong>${escape(item.candidate_name)} · ${escape(item.job_title)}</strong>
              <span>${escape(new Date(item.scheduled_at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}))} · 第 ${Number(item.round)} 轮</span>
              <small>${item.status === 'completed' ? '已完成' : '已安排'} · ${escape(item.method || '面试方式待确认')} · ${Number(item.duration_minutes)} 分钟</small>
            </a>`).join('') : '<p>暂无分配给你的面试。</p>'}
          </section>
          ${detail ? interviewDetail(detail) : detailError ? `<p class="feedback error" role="alert">${escape(detailError)}</p>` : rows.length ? '<p class="muted-text">选择一场面试查看详情和反馈。</p>' : ''}
        </div>`}
    </main>`;
}
