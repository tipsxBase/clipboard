// {"id":"example.line-count","name":"行数统计","version":"1.0.0","apiVersion":1,"permissions":["selectedText"]}
((text) =>
  String(text === '' ? 0 : text.split(/\r\n?|\n/).length))
