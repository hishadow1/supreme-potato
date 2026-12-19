export const SPELLS = [
  {id:'fireball',name:'Fireball',rune:'circle',symbol:'○',mana:18,cooldown:1.15,damage:20,description:'A blazing seeker that bursts on contact.',color:0xff733d,discovery:'Trace a closed circle.',shape:'circle'},
  {id:'heal',name:'Mending Light',rune:'line',symbol:'↑',mana:22,cooldown:4.2,heal:24,description:'Draws a warm current of life through the body.',color:0x77e5b2,discovery:'Draw a rising line or a cross.',shape:'line'},
  {id:'shield',name:'Aegis',rune:'arc',symbol:'⌒',mana:16,cooldown:5.5,description:'A prismatic ward that drinks incoming force.',color:0x69d8ef,discovery:'Raise a curved ward in one stroke.',shape:'arc'},
  {id:'icewall',name:'Frostbound',rune:'triangle',symbol:'△',mana:30,cooldown:8,damage:10,description:'Rime-crystal spires seize the ground ahead.',color:0x88e6ff,discovery:'Close a three-sided rune.',shape:'triangle',hidden:true},
  {id:'lightning',name:'Stormcall',rune:'zigzag',symbol:'ϟ',mana:26,cooldown:6,damage:27,description:'A forked bolt finds its mark in a flash.',color:0x9e9bff,discovery:'Draw a sharp, three-turn zigzag.',shape:'zigzag',hidden:true},
  {id:'blink',name:'Veilstep',rune:'spiral',symbol:'◎',mana:24,cooldown:7,description:'Fold the veil and reappear across the arena.',color:0x9f8bff,discovery:'Turn a spiral into a passage.',shape:'spiral',hidden:true},
  {id:'meteor',name:'Starfall',rune:'square',symbol:'□',mana:36,cooldown:10,damage:34,description:'Call a burning shard from the twilight.',color:0xffa24e,discovery:'Mark the four corners of a sigil.',shape:'square',hidden:true},
  {id:'lifedrain',name:'Sanguine Thread',rune:'v-shape',symbol:'∨',mana:25,cooldown:7,damage:14,heal:12,description:'A tether steals a little warmth from a rival.',color:0xec72ab,discovery:'Draw a sharp, descending valley.',shape:'v-shape',hidden:true},
  {id:'beam',name:'Astral Thread',rune:'wave',symbol:'∿',mana:28,cooldown:6.5,damage:24,description:'A bright line of force cuts through the veil.',color:0x6adfe0,discovery:'Let a wave settle into a steady line.',shape:'wave',hidden:true},
];

export class SpellRegistry {
  constructor(){this.discovered=new Set(JSON.parse(localStorage.getItem('aetherfall-spells')||'["fireball","heal","shield"]'));this.listeners=new Set()}
  get(id){return SPELLS.find(s=>s.id===id)}
  knows(id){return this.discovered.has(id)}
  discover(id){if(!this.get(id)||this.knows(id))return null;this.discovered.add(id);this.persist();const spell=this.get(id);for(const cb of this.listeners)cb(spell);return spell}
  onDiscover(cb){this.listeners.add(cb);return()=>this.listeners.delete(cb)}
  list(){return SPELLS.map(s=>({...s,unlocked:this.knows(s.id)}))}
  persist(){localStorage.setItem('aetherfall-spells',JSON.stringify([...this.discovered]))}
}
