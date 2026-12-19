export class BotAI {
  constructor(scene,cast,getState,difficulty='medium'){this.scene=scene;this.cast=cast;this.getState=getState;this.setDifficulty(difficulty);this.state='strafe';this.timer=1.5;this.strafe=1;this.enabled=false;this.lastCast=0}
  setDifficulty(difficulty){this.difficulty=difficulty;this.config={easy:{speed:2.6,think:1.25,aim:.55,healAt:25},medium:{speed:3.4,think:.75,aim:.76,healAt:42},hard:{speed:4.15,think:.43,aim:.9,healAt:58}}[difficulty]||{speed:3,think:1,aim:.7,healAt:40}}
  update(dt){if(!this.enabled)return;const s=this.getState(),bot=this.scene.rival,player=this.scene.player;this.timer-=dt;const dx=player.position.x-bot.position.x,dz=player.position.z-bot.position.z,d=Math.hypot(dx,dz)||1;if(this.timer<=0){this.timer=this.config.think;this.strafe=Math.random()>.5?1:-1;
      if(s.rival.hp<this.config.healAt&&s.rival.mana>24){this.cast('heal',true);return}
      if(this.incomingProjectileNear()){this.strafe*=-1;if(s.rival.mana>18){this.cast('shield',true);return}}
      if(d>9)this.state='approach';else this.state='strafe';
      const now=performance.now();if(now-this.lastCast>(this.difficulty==='hard'?1800:2600)&&s.rival.mana>22){this.lastCast=now;this.cast(this.difficulty==='hard'&&Math.random()>.6?'lightning':'fireball',true)}
    }
    const nx=dx/d,nz=dz/d;let vx=0,vz=0;if(this.state==='approach'){vx=nx;vz=nz}else{vx=-nz*this.strafe*.72;vz=nx*this.strafe*.72;if(d>12){vx+=nx*.45;vz+=nz*.45}}
    const speed=this.config.speed*dt;let x=bot.position.x+vx*speed,z=bot.position.z+vz*speed;const closest=this.scene.pillars?.find(p=>Math.hypot(p.position.x-x,p.position.z-z)<1.55);if(closest){x-=vx*speed*1.5;z-=vz*speed*1.5;this.strafe*=-1}bot.position.x=Math.max(-13,Math.min(13,x));bot.position.z=Math.max(-13,Math.min(13,z));bot.rotation.y=Math.atan2(nx,nz);this.scene.rival.userData.walk+=dt*5;
  }
  incomingProjectileNear(){return this.scene.effects.some(effect=>effect.type==='projectile'&&effect.owner===this.scene.player&&effect.life<effect.duration*.9)}
}
