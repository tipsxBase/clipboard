// {"id":"clipo.json-format","name":"JSON Format","version":"1.0.0","apiVersion":1,"permissions":["selectedText"]}
(text) => {
  JSON.parse(text);
  // Re-indent original tokens so duplicate keys, large integers and escapes survive.
  const tokens = text.match(/"(?:[^"\\]|\\.)*"|[{}\[\],:]|[^\s"{}\[\],:]+/g);
  let depth = 0;
  let result = '';
  const newline = () => '\n' + '  '.repeat(depth);
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === '{' || token === '[') {
      result += token;
      if (tokens[i + 1] === (token === '{' ? '}' : ']')) {
        result += tokens[++i];
      } else {
        if (++depth > 128) throw new Error();
        result += newline();
      }
    } else if (token === '}' || token === ']') {
      depth--;
      result += newline() + token;
    } else if (token === ',') {
      result += ',' + newline();
    } else {
      result += token === ':' ? ': ' : token;
    }
    if (result.length > 524288) throw new Error();
  }
  return result;
}
