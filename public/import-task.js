// One task per open workbench tab. Task state is independent of route/modal DOM.
export function createImportTask({onChange=()=>{},onFinish=()=>{}}={}){
 let state=null;
 const emit=()=>onChange(state);
 const update=patch=>{state={...state,...patch};emit();};
 function start(title,work){
  if(state?.running)return false;
  state={title,running:true,expanded:false,done:0,total:null,message:'正在准备…',details:[],error:null};emit();
  void (async()=>{
   try{const result=await work(update);update({...result,running:false});}
   catch(err){update({running:false,error:String(err?.message||err),message:'导入任务中断；已保存的文件不会丢失，可重新导入。'});}
   try{await onFinish(state);}catch{}
  })();
  return true;
 }
 return {start,get state(){return state;},toggle(){if(state)update({expanded:!state.expanded});},dismiss(){if(state&&!state.running){state=null;emit();}}};
}
