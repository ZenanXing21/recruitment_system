// Shared by appointment UI and assistant. Recruitment stage is not an appointment.
const roundByStage=Object.freeze({'已约面':1,'一面':1,'二面':2,'三面':3});
export function missingInterviewRounds(applications,interviews){
 return applications.flatMap(a=>{
  if(a.archived_at||!Object.hasOwn(roundByStage,a.status))return [];
  const round=roundByStage[a.status];
  const existing=interviews.filter(i=>i.application_id===a.id&&i.status!=='cancelled');
  // 已约面 indicates an appointment exists, regardless of the appointment's round.
  if(a.status==='已约面'?existing.length:existing.some(i=>i.round===round))return [];
  return [{...a,round}];
 });
}
