-- All three scopes are previewed before any mutation. Keys: active and alternate pairs per policy, one tenant hash slot.
local function int(v, lo, hi)
  local n=tonumber(v); if not n or n~=math.floor(n) or n<lo or n>hi then error('LIMITGATE_INVALID_INTEGER') end; return n
end
local function fmt(n) return string.format('%.0f',n) end
local function ceildiv(a,b) return math.floor((a+b-1)/b) end
local n=int(ARGV[1],1,3)
local rid=ARGV[2]
if #KEYS~=n*4 or #ARGV~=2+n*6 or not rid or #rid>128 or not string.match(rid,'^[%w_-]+$') then error('LIMITGATE_ARGUMENTS') end
local time=redis.call('TIME'); local real=tonumber(time[1])*1000+math.floor(tonumber(time[2])/1000)
local records={}; local admitted=true; local retry=0; local approximate=0; local seen={}; local shadow_denied=0; local enforced_count=0
for i=1,n do
  local off=2+(i-1)*6
  local alg=ARGV[off+1]; if alg~='TOKEN_BUCKET' and alg~='SLIDING_LOG' and alg~='SLIDING_COUNTER' then error('LIMITGATE_ALGORITHM') end
  local ver=int(ARGV[off+2],1,2147483647)
  local cap=int(ARGV[off+3],1,alg=='SLIDING_LOG' and 10000 or 1000000)
  local param=int(ARGV[off+4],1,alg=='TOKEN_BUCKET' and 1000000000 or 86400000)
  local cost=int(ARGV[off+5],1,cap); if alg=='SLIDING_LOG' and cost~=1 then error('LIMITGATE_LOG_COST') end
  local shadow=int(ARGV[off+6],0,1)==1
  local target=KEYS[4*i-3]; local target_events=KEYS[4*i-2]; local alternate=KEYS[4*i-1]; local alternate_events=KEYS[4*i]
  for _,k in ipairs({target,target_events,alternate,alternate_events}) do if seen[k] then error('LIMITGATE_DUPLICATE_SCOPE') end; seen[k]=true end
  local active_exists=redis.call('EXISTS',target,target_events)>0; local alternate_exists=redis.call('EXISTS',alternate,alternate_events)>0
  if active_exists and alternate_exists then error('LIMITGATE_MODE_STATE_CONFLICT') end
  local key=alternate_exists and alternate or target; local events=alternate_exists and alternate_events or target_events
  local exists=redis.call('EXISTS',key)==1; local has_events=redis.call('EXISTS',events)==1
  local m=redis.call('HMGET',key,'algorithm','version','capacity','parameter','last')
  local now=real; local oldcap=cap; local changed=false
  if exists then
    local oldver=int(m[2],1,2147483647); oldcap=int(m[3],1,1000000)
    local oldparam=int(m[4],1,alg=='TOKEN_BUCKET' and 1000000000 or 86400000)
    if m[1]~=alg or oldver>ver or (alg~='TOKEN_BUCKET' and oldparam~=param) or (oldver==ver and (oldcap~=cap or oldparam~=param)) then error('LIMITGATE_POLICY_MISMATCH') end
    changed=oldver<ver
    now=math.max(real,int(m[5],0,9007199254740991))
  end
  if (alg=='SLIDING_LOG' and exists~=has_events) or (alg~='SLIDING_LOG' and has_events) then error('LIMITGATE_STATE_INCONSISTENT') end
  if alternate_exists and exists and tonumber(m[2])>=ver then error('LIMITGATE_MODE_VERSION_CONFLICT') end
  local rec={key=key,events=events,target=target,target_events=target_events,migrate=alternate_exists,shadow=shadow,alg=alg,ver=ver,cap=cap,param=param,cost=cost,now=now,ok=true,retry=0}
  if alg=='TOKEN_BUCKET' then
    local max=cap*1000000; local oldmax=oldcap*1000000; local tokens=max; local full=ceildiv(max,param)
    if exists then
      tokens=int(redis.call('HGET',key,'tokens'),0,oldmax)
      if changed then
        -- Conservative version transition: no retroactive refill at the new rate; never increase existing balance.
        tokens=math.min(tokens,max)
      else
        local elapsed=now-tonumber(m[5]); if elapsed>=full then tokens=max else tokens=math.min(max,tokens+elapsed*param) end
      end
    end
    rec.tokens=tokens; rec.duration=full; rec.ok=tokens>=cost*1000000
    if not rec.ok then rec.retry=ceildiv(cost*1000000-tokens,param)+now-real end
  elseif alg=='SLIDING_LOG' then
    local cutoff=now-param; local prior=redis.call('ZSCORE',events,rid)
    if prior and tonumber(prior)>cutoff then error('LIMITGATE_DUPLICATE_REQUEST') end
    local count=redis.call('ZCOUNT',events,'('..fmt(cutoff),'+inf')
    rec.cutoff=cutoff; rec.count=count; rec.duration=param; rec.ok=count<cap
    if not rec.ok then
      local oldest=redis.call('ZRANGEBYSCORE',events,'('..fmt(cutoff),'+inf','WITHSCORES','LIMIT',count-cap,1)
      rec.retry=math.max(1,tonumber(oldest[2])+param-real)
    end
  else
    if not shadow then approximate=1 end
    local idx=math.floor(now/param); local elapsed=now%param; local cur,prev=0,0
    if exists then
      local s=redis.call('HMGET',key,'index','current','previous'); local oldidx=int(s[1],0,idx)
      cur=int(s[2],0,1000000); prev=int(s[3],0,1000000)
      if idx==oldidx+1 then prev,cur=cur,0 elseif idx>oldidx+1 then prev,cur=0,0 end
    end
    local usage=cur*param+prev*(param-elapsed); rec.index=idx; rec.current=cur; rec.previous=prev; rec.usage=usage; rec.duration=param*2
    rec.ok=usage+cost*param<=cap*param
    if not rec.ok then
      if cur+cost<=cap then rec.retry=ceildiv(usage+cost*param-cap*param,prev) else rec.retry=param-elapsed+ceildiv(param*(cur+cost-cap),cur) end
      rec.retry=math.max(1,rec.retry+now-real)
    end
  end
  if shadow then if not rec.ok then shadow_denied=shadow_denied+1 end else enforced_count=enforced_count+1; if not rec.ok then admitted=false; retry=math.max(retry,rec.retry) end end
  records[i]=rec
end
local remaining=1000000
for _,r in ipairs(records) do
  local left=0; local keep=true
  local charge=(r.shadow and r.ok) or (not r.shadow and admitted)
  if r.migrate then
    if redis.call('EXISTS',r.key)==1 then redis.call('RENAME',r.key,r.target) end
    if redis.call('EXISTS',r.events)==1 then redis.call('RENAME',r.events,r.target_events) end
    r.key=r.target; r.events=r.target_events
  end
  if r.alg=='TOKEN_BUCKET' then
    if charge then r.tokens=r.tokens-r.cost*1000000 end
    redis.call('HSET',r.key,'tokens',fmt(r.tokens)); left=math.floor(r.tokens/(r.cost*1000000))
  elseif r.alg=='SLIDING_LOG' then
    redis.call('ZREMRANGEBYSCORE',r.events,'-inf',fmt(r.cutoff))
    if charge then redis.call('ZADD',r.events,'NX',fmt(r.now),rid); r.count=r.count+1 end
    left=math.max(0,r.cap-r.count)
    if r.count==0 then redis.call('DEL',r.key,r.events); keep=false end
  else
    if charge then r.current=r.current+r.cost; r.usage=r.usage+r.cost*r.param end
    redis.call('HSET',r.key,'index',fmt(r.index),'current',fmt(r.current),'previous',fmt(r.previous))
    left=math.max(0,math.floor((r.cap*r.param-r.usage)/(r.param*r.cost)))
  end
  if keep then
    local ttl=r.duration+1000+r.now-real
    redis.call('HSET',r.key,'algorithm',r.alg,'version',fmt(r.ver),'capacity',fmt(r.cap),'parameter',fmt(r.param),'last',fmt(r.now))
    redis.call('PEXPIRE',r.key,fmt(ttl))
    if r.alg=='SLIDING_LOG' then redis.call('PEXPIRE',r.events,fmt(ttl)) end
  end
  if not r.shadow then remaining=math.min(remaining,left) end
end
return {admitted and 1 or 0,enforced_count>0 and remaining or 0,retry,real,approximate,shadow_denied,enforced_count}
