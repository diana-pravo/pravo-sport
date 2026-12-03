import {createContext,useContext,useEffect,useState,useRef} from "react";

// Only a same-origin API prefix is accepted. No storage credentials or public buckets in the browser.
const rawBase=String(import.meta.env.VITE_MEDIA_API_BASE_URL||"").trim().replace(/\/$/,"");
const remote=Boolean(rawBase);
const validBase=/^\/[a-zA-Z0-9/_-]+$/.test(rawBase)&&!rawBase.startsWith("//");
const MAX_BYTES=2*1024*1024;
const MIME=["image/jpeg","image/png","image/webp"];
const DB="pravo-sport-media";
const STORE="placements";
export function validatePhoto(file){
  if(!file||!MIME.includes(file.type))throw new Error("Выберите изображение JPG, PNG или WebP.");
  if(file.size===0||file.size>MAX_BYTES)throw new Error("Размер изображения должен быть от 1 байта до 2 МБ.");
}
async function inspectPhoto(file){
  validatePhoto(file);
  const u=URL.createObjectURL(file);
  try{
    await new Promise((resolve,reject)=>{
      const img=new Image();
      img.onload=()=>{if(img.naturalWidth*img.naturalHeight>25000000)reject(new Error("Изображение слишком большое: максимум 25 Мп."));else resolve();};
      img.onerror=()=>reject(new Error("Не удалось прочитать изображение. Выберите другой файл."));
      img.src=u;
    });
  }finally{URL.revokeObjectURL(u);}
}
function dataURL(file){return new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(String(r.result));r.onerror=()=>reject(new Error("Не удалось прочитать файл."));r.readAsDataURL(file);});}
function openDb(){return new Promise((resolve,reject)=>{
  const req=indexedDB.open(DB,1);
  req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains(STORE))req.result.createObjectStore(STORE,{keyPath:"slot"});};
  req.onsuccess=()=>resolve(req.result);
  req.onerror=()=>reject(new Error("Хранилище браузера недоступно."));
  req.onblocked=()=>reject(new Error("Закройте другие вкладки сервиса и повторите."));
});}
async function dbOp(mode,action){
  const db=await openDb();
  try{return await new Promise((resolve,reject)=>{
    const tx=db.transaction(STORE,mode);
    const req=action(tx.objectStore(STORE));
    tx.oncomplete=()=>resolve(req.result);
    tx.onerror=tx.onabort=()=>reject(new Error("Не удалось сохранить или прочитать фото. Проверьте свободное место в браузере."));
  });}finally{db.close();}
}
function validSlot(slot){return /^(banner:(hero|participate|community|motivation|support|news)|(?:challenge|event|news):[a-zA-Z0-9_-]{1,120})$/.test(slot);}
function normalize(entry){
  if(!entry||!validSlot(entry.slot))throw new Error("Некорректная запись медиахранилища.");
  if(entry.url!==null&&!(typeof entry.url==="string"&&entry.url.startsWith("/")&&!entry.url.startsWith("//")&&!entry.url.includes("\\")))throw new Error("Сервер должен возвращать внутренний адрес изображения.");
  return {slot:entry.slot,url:entry.url,name:String(entry.name||"")};
}
async function api(path,options={}){
  if(!validBase)throw new Error("Настройте VITE_MEDIA_API_BASE_URL как внутренний путь, например /api.");
  const res=await fetch(rawBase+path,{credentials:"same-origin",cache:"no-store",...options});
  if(!res.ok)throw new Error(res.status===401||res.status===403?"Нет прав на работу с медиахранилищем.":"Медиахранилище недоступно ("+res.status+").");
  return res.json();
}
async function list(){
  if(!remote)return dbOp("readonly",s=>s.getAll());
  const body=await api("/media/placements");
  if(!Array.isArray(body.placements))throw new Error("Некорректный ответ медиахранилища.");
  return body.placements.map(normalize);
}
async function put(slot,file){
  if(!validSlot(slot))throw new Error("Некорректное место размещения фото.");
  if(file)await inspectPhoto(file);
  if(remote){
    const body=new FormData();
    body.append("action",file?"replace":"reset");
    if(file)body.append("file",file,file.name);
    const entry=normalize(await api("/admin/media/placements/"+encodeURIComponent(slot),{method:"PUT",body}));
    if(entry.slot!==slot||(file&&!entry.url)||(!file&&entry.url!==null))throw new Error("Сервер не подтвердил изменение фото.");
    return entry;
  }
  const entry={slot,url:file?await dataURL(file):null,name:file?file.name:""};
  await dbOp("readwrite",s=>s.put(entry));
  return entry;
}
const Context=createContext(null);
export function useMedia(){return useContext(Context);}
export function MediaProvider({children}){
  const [entries,setEntries]=useState({});
  const [ready,setReady]=useState(false);
  const [error,setError]=useState("");
  const refresh=async()=>{
    setError("");setReady(false);
    try{const rows=await list();setEntries(Object.fromEntries(rows.map(x=>[x.slot,x])));setReady(true);}
    catch(e){setError(e.message||"Не удалось загрузить фотографии.");}
  };
  useEffect(()=>{refresh();},[]);
  const save=async(slot,file)=>{
    if(!ready)throw new Error("Медиахранилище не готово.");
    const entry=await put(slot,file);
    setEntries(p=>({...p,[slot]:entry}));
    return entry;
  };
  const resolve=(slot,legacy="",fallback="")=>Object.prototype.hasOwnProperty.call(entries,slot)?entries[slot].url||fallback:legacy||fallback;
  return <Context.Provider value={{entries,ready,error,refresh,save,resolve,remote}}>{children}</Context.Provider>;
}
export function legacyPhoto(item){
  return item?.attachmentData&&/^image\/(jpeg|png|webp)$/.test(String(item.attachmentType||""))?item.attachmentData:"";
}
export function MediaImage({slot,legacy="",fallback="",alt="",style={},...props}){
  const media=useMedia();
  const src=media.resolve(slot,legacy,fallback);
  const [failed,setFailed]=useState("");
  const shown=src&&src!==failed?src:fallback&&fallback!==failed&&fallback!==src?fallback:"";
  return shown?<img key={shown} src={shown} alt={alt} style={style} onError={()=>setFailed(shown)} {...props}/>:null;
}
export function usePreview(file){
  const [preview,setPreview]=useState("");
  useEffect(()=>{if(!file){setPreview("");return;}const url=URL.createObjectURL(file);setPreview(url);return()=>URL.revokeObjectURL(url);},[file]);
  return preview;
}
export function MediaEditor({slot,legacy="",fallback="",label="Обложка",description=""}){
  const media=useMedia();
  const [file,setFile]=useState(null);
  const [busy,setBusy]=useState(false);
  const lock=useRef(false);
  const [error,setError]=useState("");
  const [message,setMessage]=useState("");
  const preview=usePreview(file);
  const inputRef=useRef(null);
  const save=async(reset=false)=>{
    if(lock.current||!media.ready||(!reset&&!file))return;
    lock.current=true;setBusy(true);setError("");setMessage("");
    try{await media.save(slot,reset?null:file);setFile(null);if(inputRef.current)inputRef.current.value="";setMessage(reset?"Стандартное изображение восстановлено.":"Фото сохранено.");}
    catch(e){setError(e.message||"Не удалось сохранить фото.");}
    finally{lock.current=false;setBusy(false);}
  };
  return <div style={{border:"1px solid #E7DDED",borderRadius:18,padding:14,display:"grid",gap:10,minWidth:0}}>
    <strong style={{fontSize:14}}>{label}</strong>
    {description&&<span className="muted" style={{fontSize:12}}>{description}</span>}
    <div style={{height:132,background:"#F3EDF7",borderRadius:12,overflow:"hidden",display:"grid",placeItems:"center"}}>
      {preview?<img src={preview} alt="Предпросмотр нового фото" style={{width:"100%",height:"100%",objectFit:"cover"}}/>:media.resolve(slot,legacy,fallback)?<MediaImage slot={slot} legacy={legacy} fallback={fallback} alt="Текущее фото" style={{width:"100%",height:"100%",objectFit:"cover"}}/>:<span className="muted">Фото не добавлено</span>}
    </div>
    <label style={{fontSize:12}}>Выбрать новое фото (JPG, PNG, WebP, до 2 МБ)
      <input ref={inputRef} type="file" accept="image/jpeg,image/png,image/webp" disabled={busy||!media.ready} onChange={e=>{
        setError("");setMessage("");const f=e.target.files?.[0];if(!f){setFile(null);return;}
        try{validatePhoto(f);setFile(f);}catch(err){setError(err.message);setFile(null);e.target.value="";}
      }}/>
    </label>
    <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
      <button type="button" className="primary-btn" style={{width:"auto",padding:"9px 13px"}} disabled={!file||busy||!media.ready} onClick={()=>save()}>{busy?"Сохранение…":"Сохранить фото"}</button>
      <button type="button" className="mini-btn" disabled={busy||!media.ready} onClick={()=>save(true)}>Вернуть стандартное</button>
    </div>
    {media.error&&<div role="alert" style={{color:"#B52F2F",fontSize:12}}>{media.error} <button type="button" className="mini-btn" onClick={media.refresh}>Повторить</button></div>}
    {!media.ready&&!media.error&&<span className="muted" role="status">Загрузка медиахранилища…</span>}
    {error&&<span role="alert" style={{color:"#B52F2F",fontSize:12}}>{error}</span>}
    {message&&<span role="status" style={{color:"#08783F",fontSize:12}}>{message}</span>}
  </div>;
}
