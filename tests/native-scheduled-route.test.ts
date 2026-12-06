import { expect,test } from 'vitest';
import { scheduledRoute,unavailableNative } from '../src/shared/native-scheduled';
import { nativeLabels,nativeLabel } from '../src/shared/schedule-labels';
const now=Date.now(),due=now+3600000;
const available={...unavailableNative(),account:true,healthy:true};
test('available text and one photo/video use native, before choosing a time too',()=>{
 for(const file of [undefined,{kind:'image' as const},{kind:'video' as const}])expect(scheduledRoute(file,due,available,now)).toEqual({route:'native'});
 expect(scheduledRoute(undefined,undefined,available,now)).toEqual({route:'native'});
});
test('account rollout disabled keeps the original line without a reason',()=>expect(scheduledRoute({kind:'voice'},now,{...available,account:false,connected:false},now)).toEqual({route:'local'}));
test.each([
 ['voice',{kind:'voice'},now,{...available,chat:false,count:30,connected:false,healthy:false}],
 ['document',{kind:'document'},now,{...available,chat:false,count:30,connected:false,healthy:false}],
 ['audio',{kind:'audio'},now,{...available,chat:false,count:30,connected:false,healthy:false}],
 ['minimum',undefined,now+9*60000,{...available,chat:false,count:30,connected:false,healthy:false}],
 ['chat',undefined,due,{...available,chat:false,count:30,connected:false,healthy:false}],
 ['limit',undefined,due,{...available,count:30,connected:false,healthy:false}],
 ['offline',undefined,due,{...available,connected:false,healthy:false}],
 ['unavailable',undefined,due,{...available,healthy:false}],
] as const)('route reason %s wins over later reasons',(reason,file,time,availability)=>expect(scheduledRoute(file,time,availability,now)).toEqual({route:'local',reason}));
test('media gating and changed native time limits are respected',()=>{
 expect(scheduledRoute({kind:'image'},due,{...available,media:false},now)).toEqual({route:'local',reason:'chat'});
 expect(scheduledRoute(undefined,now+660000,{...available,min:900},now)).toEqual({route:'local',reason:'minimum'});
 expect(scheduledRoute(undefined,now+15*86400000,available,now).route).toBe('local');
});
test('the clock and reconnecting recompute the route without a sticky fallback',()=>{
 expect(scheduledRoute(undefined,now+600000,available,now).route).toBe('native');
 const minute=Math.floor(now/60000)*60000;
 expect(scheduledRoute(undefined,minute+600000,available,minute+59999).route).toBe('native');
 expect(scheduledRoute(undefined,minute+600000,available,minute+60000).reason).toBe('minimum');
 expect(scheduledRoute(undefined,due,{...available,connected:false},now).reason).toBe('offline');
 expect(scheduledRoute(undefined,due,available,now).route).toBe('native');
});
test('every native label has English and Spanish copy',()=>{for(const key of Object.keys(nativeLabels) as (keyof typeof nativeLabels)[]){expect(nativeLabel(key,'en')).toBeTruthy();expect(nativeLabel(key,'es-CL')).toBeTruthy();}});

test('native lower bound uses the current minute and the upper bound uses current seconds',()=>{
 const minute=1800000000000;
 expect(scheduledRoute(undefined,minute+600000,available,minute+59000).route).toBe('native');
 expect(scheduledRoute(undefined,minute+599000,available,minute+59000).reason).toBe('minimum');
 expect(scheduledRoute(undefined,minute+59000+1209601000,available,minute+59000).reason).toBe('minimum');
});
