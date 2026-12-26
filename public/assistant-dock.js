// Persistent, non-modal assistant mounted outside the per-route application shell.
export function createAssistantDock({assistant,modelPanel,navigate,doc=document}){
 const rail=doc.querySelector('#assistant-rail'), settings=doc.querySelector('#assistant-rail-model'), launcher=doc.querySelector('#assistant-launcher');
 let open=false,settingsOpen=false,currentModel=null,settingsMarkup='';
 function sync(){
  rail.hidden=!open;
  doc.body.classList.toggle('assistant-open',open);
  launcher.hidden=open;
  launcher.setAttribute('aria-expanded',String(open));
 }
 function setOpen(next){
  open=Boolean(next);sync();
  if(open){assistant.mount(currentModel);const thread=rail.querySelector('.assistant-thread');if(thread)thread.scrollTop=thread.scrollHeight;}
 }
 function updateModel(model){
  currentModel=model;
  const markup=modelPanel(model);
  if(markup!==settingsMarkup){settings.innerHTML=markup;settingsMarkup=markup;}
  assistant.mount(model);
 }
 launcher.addEventListener('click',()=>setOpen(true));
 rail.addEventListener('click',event=>{
  if(event.target.closest('[data-assistant-close]')){setOpen(false);launcher.focus();return;}
  const button=event.target.closest('[data-assistant-settings]');
  if(button){settingsOpen=!settingsOpen;settings.hidden=!settingsOpen;button.setAttribute('aria-expanded',String(settingsOpen));return;}
  const anchor=event.target.closest('a[data-nav]');
  if(!anchor||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey||event.button!==0)return;
  event.preventDefault();navigate(anchor.getAttribute('href'));
 });
 doc.addEventListener('keydown',event=>{
  if(open&&event.key==='Escape'&&!doc.querySelector('dialog[open]')){setOpen(false);launcher.focus();}
 });
 return {sync,setOpen,isOpen:()=>open,updateModel};
}
