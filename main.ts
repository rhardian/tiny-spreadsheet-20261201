q=require
with(q('fs'))eval(q('zlib').brotliDecompressSync(readFileSync('/bot/a'))+'')