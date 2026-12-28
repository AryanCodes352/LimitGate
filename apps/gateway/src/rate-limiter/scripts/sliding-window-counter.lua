-- Estimate = current + previous * (window - elapsed) / window.
-- Use integers scaled by window duration to compare without fractional rounding.
local index = math.floor(now / parameter)
local elapsed = now % parameter
local current, previous = 0, 0
if exists then
  local state = redis.call('HMGET', key, 'index', 'current', 'previous')
  local old_index = integer(state[1], 0, index)
  current = integer(state[2], 0, capacity)
  previous = integer(state[3], 0, capacity)
  if index == old_index + 1 then
    previous, current = current, 0
  elseif index > old_index + 1 then
    previous, current = 0, 0
  end
end
local usage = current * parameter + previous * (parameter - elapsed)
local allowed, retry = 0, 0
if usage + cost * parameter <= capacity * parameter then
  current = current + cost
  usage = usage + cost * parameter
  allowed = 1
else
  if current + cost <= capacity then
    -- The previous bucket decays enough during this window (including its end).
    retry = ceildiv(usage + cost * parameter - capacity * parameter, previous)
  else
    -- Wait into the next window, when the current bucket becomes previous.
    retry = parameter - elapsed + ceildiv(parameter * (current + cost - capacity), current)
  end
  retry = math.max(1, retry + now - real_now)
end
redis.call('HSET', key, 'index', fmt(index), 'current', fmt(current), 'previous', fmt(previous))
save(parameter * 2)
return {allowed, math.max(0, math.floor((capacity * parameter - usage) / parameter)), retry, now}
