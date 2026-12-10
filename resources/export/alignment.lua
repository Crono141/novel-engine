--[[
Novel Engine export filter: paragraph alignment.

The editor stores alignment as Pandoc fenced divs (::: {.center} … :::), and
older manuscripts may contain raw HTML (<p align="center"> … </p>). Pandoc keeps
neither as alignment on its own:

  DOCX  aligned divs get a custom paragraph style ("Centered", "Right Aligned",
        "Justified") defined in the bundled reference.docx.
  EPUB  and other HTML-based formats get an inline text-align style.

Raw <p align> blocks are converted to the same divs first.
]]

local STYLES = { center = 'Centered', right = 'Right Aligned', justify = 'Justified' }
local KNOWN = { left = true, center = true, right = true, justify = true }

local function alignment_of(div)
  if #div.classes == 1 and KNOWN[div.classes[1]] and div.identifier == '' and #div.attributes == 0 then
    return div.classes[1]
  end
  return nil
end

local function apply(div, align)
  if align == 'left' then
    return div.content -- the default; just unwrap
  end
  if FORMAT:match('docx') then
    div.attributes['custom-style'] = STYLES[align]
  else
    div.attributes['style'] = 'text-align: ' .. align .. ';'
  end
  return div
end

local function html_open_align(block)
  if block.t ~= 'RawBlock' or block.format ~= 'html' then return nil end
  local align = block.text:lower():match('^%s*<p%s+align%s*=%s*"?(%a+)"?%s*>%s*$')
  if align and KNOWN[align] then return align end
  return nil
end

local function is_html_close_p(block)
  return block.t == 'RawBlock' and block.format == 'html' and block.text:match('^%s*</p>%s*$') ~= nil
end

local function blocks(list)
  local out = pandoc.List()
  local i = 1
  while i <= #list do
    local block = list[i]
    local align = html_open_align(block)
    local close = nil
    if align then
      for j = i + 1, #list do
        if is_html_close_p(list[j]) then close = j break end
      end
    end
    if align and close then
      local inner = pandoc.List()
      for k = i + 1, close - 1 do inner:insert(list[k]) end
      local result = apply(pandoc.Div(inner), align)
      if result.t == 'Div' then out:insert(result) else out:extend(result) end
      i = close + 1
    else
      if block.t == 'Div' then
        local a = alignment_of(block)
        if a then
          local result = apply(block, a)
          if result.t == 'Div' then out:insert(result) else out:extend(result) end
          i = i + 1
          goto continue
        end
      end
      out:insert(block)
      i = i + 1
    end
    ::continue::
  end
  return out
end

return {
  { Blocks = blocks },
}
