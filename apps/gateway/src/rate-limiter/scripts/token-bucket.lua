-- Integer microtokens: 1 token = 1,000,000 units.
-- refillMilliPerSecond is numerically equal to microtokens added per millisecond.
local scale = 1000000
local max_units = capacity * scale
local wanted = cost * scale
local full_refill_ms = ceildiv(max_units, parameter)
local tokens = max_units
if exists then
  tokens = integer(redis.call('HGET', key, 'tokens'), 0, max_units)
  local elapsed = now - tonumber(meta[5])
  -- Cap before multiplying; avoids multiplying a huge elapsed time by the rate.
  if elapsed >= full_refill_ms then
    tokens = max_units
  else
    tokens = math.min(max_units, tokens + elapsed * parameter)
  end
end
local allowed, retry = 0, 0
if tokens >= wanted then
  tokens = tokens - wanted
  allowed = 1
else
  retry = ceildiv(wanted - tokens, parameter) + now - real_now
end
redis.call('HSET', key, 'tokens', fmt(tokens))
save(full_refill_ms)
return {allowed, math.floor(tokens / scale), retry, now}
