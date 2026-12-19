export class NetworkManager {
  constructor(){this.socket=null;this.connected=false;this.callbacks=new Map()}
  async connect(url=import.meta.env.VITE_ARENA_WS||'ws://localhost:4174'){
    if(this.socket?.readyState===WebSocket.OPEN)return{connected:true};
    if(!url)return{connected:false,reason:'No arena relay configured'};
    return new Promise(resolve=>{try{const socket=new WebSocket(url);let settled=false;const timeout=setTimeout(()=>{if(!settled){settled=true;socket.close();resolve({connected:false,reason:'Arena relay timed out'})}},2500);socket.onopen=()=>{clearTimeout(timeout);settled=true;this.socket=socket;this.connected=true;socket.onmessage=e=>this.receive(e.data);socket.onclose=()=>{this.connected=false;this.emit('disconnect')};resolve({connected:true})};socket.onerror=()=>{clearTimeout(timeout);if(!settled){settled=true;resolve({connected:false,reason:'Arena relay unavailable'})}}}catch{resolve({connected:false,reason:'WebSocket could not be opened'})}})
  }
  on(event,callback){const set=this.callbacks.get(event)||new Set();set.add(callback);this.callbacks.set(event,set);return()=>set.delete(callback)}
  send(type,payload={}){if(this.socket?.readyState===WebSocket.OPEN)this.socket.send(JSON.stringify({type,payload,at:Date.now()}))}
  receive(raw){try{const message=JSON.parse(raw);this.emit(message.type,message.payload)}catch{}}
  emit(event,payload){for(const callback of this.callbacks.get(event)||[])callback(payload)}
  disconnect(){this.socket?.close();this.connected=false}
}
