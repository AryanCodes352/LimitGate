-- Exact count over (now - window, now]; one entry per admitted request.
local events = KEYS[2]
local has_events = redis.call('EXISTS', events) == 1
if exists ~= has_events then error('LIMITGATE_LOG_STATE_INCONSISTENT') end
local existing_score = redis.call('ZSCORE', events, request_id)
if existing_score and tonumber(existing_score) > now - parameter then error('LIMITGATE_DUPLICATE_REQUEST') end
redis.call('ZREMRANGEBYSCORE', events, '-inf', fmt(now - parameter))
local count = redis.call('ZCARD', events)
local allowed, retry = 0, 0
if count < capacity then
  redis.call('ZADD', events, 'NX', fmt(now), request_id)
  count = count + 1
  allowed = 1
else
  local oldest = redis.call('ZRANGE', events, 0, 0, 'WITHSCORES')
  retry = math.max(1, tonumber(oldest[2]) + parameter - real_now)
end
save(parameter)
redis.call('PEXPIRE', events, fmt(ttl(parameter)))
return {allowed, math.max(0, capacity - count), retry, now}
