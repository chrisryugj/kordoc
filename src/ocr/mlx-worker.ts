/**
 * 애플 실리콘 GPU 를 MLX 로 쓰는 프로세스의 본문 (KORDOC_MLX_PYTHON 이 가리키는 파이썬이 돌린다. ort-pool 이 띄운다).
 *
 * 같은 줄을 onnxruntime 의 WebGPU 보다 네 배 빠르게 읽는다(M1 Max 실측 줄마다 16ms → 4ms). 파이썬 묶음은 mlx 만 있으면 된다.
 * ONNX 파일을 그대로 읽어 MLX 연산으로 옮기고, 폭이 다른 줄을 한 묶음으로 읽는다. 폭을 맞추려고 채운 자리는 합성곱 앞마다 0 으로 되돌리고
 * 평균과 어텐션에서 빼므로, 줄마다 제 폭으로 읽는 것과 식이 같다. 묶음의 넓이(줄 수 × 폭)를 늘 AREA 로 맞춰 GPU 메모리를 되풀이해 쓴다.
 * 묶음마다 크기가 다르면 메모리를 새로 얻느라 CPU 를 열 배 쓰고 보관량이 10GB 까지 늘었다.
 *
 * 주고받는 꼴: 4바이트 길이(리틀엔디언) + JSON 머리 + 머리의 bytes 만큼의 값
 */

import { REC_HEIGHT } from "./crop.js"
import { DET_MEAN, DET_STD } from "./engine-params.js"

export const MLX_SRC = String.raw`
import json, os, queue, struct, sys, threading
import mlx.core as mx

AREA, WIDTHS = 7680, (320, 480, 640, 960, 1280, 1920, 2560, 3840, 7680)
HEIGHT, MEAN, STD = ${REC_HEIGHT}, ${JSON.stringify(DET_MEAN)}, ${JSON.stringify(DET_STD)}
mx.set_cache_limit(1 << 30)

# ── ONNX 읽기 (protobuf) ──

def fields(b):
    i = 0
    def varint():
        nonlocal i
        r = s = 0
        while True:
            x = b[i]; i += 1; r |= (x & 127) << s; s += 7
            if x < 128: return r
    while i < len(b):
        tag = varint(); kind = tag & 7
        if kind == 0: yield tag >> 3, varint(); continue
        n = 8 if kind == 1 else 4 if kind == 5 else varint()
        yield tag >> 3, b[i:i + n]; i += n

def ints(v):
    """int64 하나 또는 묶어 적은 여럿"""
    if isinstance(v, int): return [v - (1 << 64) if v >> 63 else v]
    out, r, s = [], 0, 0
    for x in v:
        r |= (x & 127) << s; s += 7
        if x < 128: out += ints(r); r = s = 0
    return out

def tensor(b):
    """실수는 MLX 배열, 정수는 파이썬 목록(모양 계산에만 쓰인다)"""
    dims, kind, name, raw, floats, longs = [], 1, "", None, b"", []
    for no, v in fields(b):
        if no == 1: dims += ints(v)
        elif no == 2: kind = v
        elif no == 4: floats += bytes(v)
        elif no in (5, 7): longs += ints(v)
        elif no == 8: name = str(v, "utf8")
        elif no == 9: raw = v
    if kind in (6, 7): return name, ([k for k, in struct.iter_unpack("<i" if kind == 6 else "<q", raw)] if raw is not None else longs)
    if kind != 1: raise ValueError("ONNX 텐서 형식 %d" % kind)
    data = raw if raw is not None else floats
    return name, mx.array(memoryview(bytes(data)).cast("f")).reshape(dims)

def attribute(b):
    name, value, many = "", None, []
    for no, v in fields(b):
        if no == 1: name = str(v, "utf8")
        elif no == 2: value = struct.unpack("<f", v)[0]
        elif no == 3: value = ints(v)[0]
        elif no == 4: value = str(v, "utf8")
        elif no == 5: value = tensor(v)[1]
        elif no == 8: many += ints(v)
    return name, many if value is None else value

class V:
    """GPU 값. last: 4차원 값이 NHWC 로 놓여 있다(MLX 합성곱의 꼴). valid: 줄마다 지금 해상도에서의 제 폭(쪽은 없음)"""
    def __init__(self, a, last=False, valid=None): self.a, self.last, self.valid = a, last, valid
    def nchw(self): return self.a.transpose(0, 3, 1, 2) if self.last else self.a
    def nhwc(self): return self.a if self.last else self.a.transpose(0, 2, 3, 1)
    def size(self): s = self.a.shape; return [s[0], s[3], s[1], s[2]] if self.last else list(s)

class Model:
    def __init__(self, path):
        graph = next(v for no, v in fields(memoryview(open(path, "rb").read())) if no == 7)
        self.nodes, self.const, self.weights, inputs = [], {}, {}, []
        for no, v in fields(graph):
            if no == 5: name, value = tensor(v); self.const[name] = value
            elif no == 11: inputs.append(next(str(x, "utf8") for n, x in fields(v) if n == 1))
            elif no == 1:
                ins, outs, op, attrs = [], [], "", {}
                for n, x in fields(v):
                    if n == 1: ins.append(str(x, "utf8"))
                    elif n == 2: outs.append(str(x, "utf8"))
                    elif n == 4: op = str(x, "utf8")
                    elif n == 5: k, a = attribute(x); attrs[k] = a
                if op == "Constant": self.const[outs[0]] = attrs["value"]
                else: self.nodes.append((getattr(self, op), op, ins, outs[0], attrs))
        self.input = next(n for n in inputs if n not in self.const)
        # 글자 확률은 마지막 Softmax 앞의 점수에서 바로 뽑는다(top). 확률표를 따로 만들지 않는다
        self.scores = self.nodes[-1][1] == "Softmax"
        if self.scores: self.nodes.pop()
        self.run = mx.compile(self.top if self.scores else lambda x: self.forward(x).nchw())

    def forward(self, x, valid=None):
        v = {**self.const, self.input: V(x, True, valid)}
        for f, op, ins, out, attrs in self.nodes:
            i = [v[k] if k else None for k in ins]
            r = v[out] = f(attrs, i, ins)
            if isinstance(r, V) and r.valid is None: r.valid = next(k.valid for k in i if isinstance(k, V))
        return r

    def top(self, x, valid):
        """시점마다 1위 글자·확률과 2위 확률, 줄마다 시점 수"""
        r = self.forward(x, valid); l = r.nchw(); self.classes = l.shape[-1]; best = mx.argmax(l, -1); total = mx.logsumexp(l, -1)
        second = mx.max(mx.where(mx.arange(l.shape[-1]) == best[..., None], mx.array(-mx.inf), l), -1)
        return best.astype(mx.int32), mx.exp(mx.max(l, -1) - total), mx.exp(second - total), r.valid

    def weight(self, name, value, order=None):
        """상수를 GPU 가 쓰는 놓임새로 한 번만 바꾼다"""
        key = name, order
        if key not in self.weights: self.weights[key] = mx.contiguous(value.transpose(*order)) if order else value
        return self.weights[key]

    def clean(self, x):
        """제 폭 밖을 0 으로"""
        a = x.nhwc()
        return a if x.valid is None else a * (mx.arange(a.shape[2]) < x.valid[:, None])[:, None, :, None]

    # ── 합성곱 층 ──
    def Conv(self, at, i, ins):
        w, p, s, d = i[1], at.get("pads", [0] * 4), at.get("strides", [1, 1]), at.get("dilations", [1, 1])
        k = w.shape[3]; x = self.clean(i[0]) if k > 1 else i[0].nhwc()
        if at.get("auto_pad", "NOTSET") == "SAME_UPPER":
            if i[0].valid is not None: raise ValueError("Conv SAME_UPPER")
            need = [max(0, ((n - 1) // t) * t + z - n) for n, t, z in zip(x.shape[1:3], s, w.shape[2:])]
            p = [need[0] // 2, need[1] // 2, need[0] - need[0] // 2, need[1] - need[1] // 2]
        near = p[:2]
        if p[:2] != p[2:]: x, near = mx.pad(x, [(0, 0), (p[0], p[2]), (p[1], p[3]), (0, 0)]), [0, 0]
        y = mx.conv2d(x, self.weight(ins[1], w, (0, 2, 3, 1)), stride=s, padding=near, dilation=d, groups=at.get("group", 1))
        return V(y + i[2] if len(i) > 2 else y, True, None if i[0].valid is None else (i[0].valid + p[1] + p[3] - d[1] * (k - 1) - 1) // s[1] + 1)
    def ConvTranspose(self, at, i, ins):
        p = at.get("pads", [0] * 4)
        y = mx.conv_transpose2d(i[0].nhwc(), self.weight(ins[1], i[1], (1, 2, 3, 0)), stride=at.get("strides", [1, 1]), padding=(p[0], p[1]))
        return V(y + i[2] if len(i) > 2 else y, True)
    def BatchNormalization(self, at, i, ins):
        d = mx.sqrt(i[4] + at.get("epsilon", 1e-5)); k, b = i[1] / d, i[2] - i[3] * i[1] / d
        return V(i[0].nhwc() * k + b, True)
    def GlobalAveragePool(self, at, i, ins):
        x = self.clean(i[0]); n = x.shape[1] * (x.shape[2] if i[0].valid is None else i[0].valid[:, None, None, None])
        return V(x.sum((1, 2), keepdims=True) / n, True)
    def AveragePool(self, at, i, ins):
        (h, w), x = at["kernel_shape"], i[0].nhwc(); n, H, W, c = x.shape
        if any(at.get("pads", [])) or at.get("strides") != [h, w]: raise ValueError("AveragePool")
        return V(x[:, :H // h * h, :W // w * w].reshape(n, H // h, h, W // w, w, c).mean((2, 4)), True, i[0].valid // w)
    def MaxPool(self, at, i, ins):
        # 오른쪽과 아래로 한 칸씩 겹쳐 보는 것 하나뿐이다
        if at["kernel_shape"] != [2, 2] or at.get("strides") != [1, 1] or at.get("auto_pad") != "SAME_UPPER": raise ValueError("MaxPool")
        x = mx.pad(i[0].nhwc(), [(0, 0), (0, 1), (0, 1), (0, 0)], constant_values=-mx.inf); x = mx.maximum(x[:, 1:], x[:, :-1])
        return V(mx.maximum(x[:, :, 1:], x[:, :, :-1]), True)
    def Resize(self, at, i, ins):
        s = [int(k) for k in i[2].tolist()]
        if at.get("mode", "nearest") != "nearest": raise ValueError("Resize")
        return V(mx.repeat(mx.repeat(i[0].nhwc(), s[2], 1), s[3], 2), True)

    # ── 원소마다 ──
    def pair(self, i, ins, f):
        x, y = i
        if isinstance(x, list): return [f(a, b) for a, b in zip(x, y if isinstance(y, list) else y.reshape(-1).tolist())]
        if isinstance(x, V) and isinstance(y, V): return V(f(x.a, y.a), x.last) if x.last == y.last else V(f(x.nchw(), y.nchw()))
        g = x if isinstance(x, V) else y
        def lay(k, name): return k.a if isinstance(k, V) else self.weight(name, k.reshape([1] * (4 - k.ndim) + list(k.shape)), (0, 2, 3, 1)) if g.last and k.ndim else k
        return V(f(lay(x, ins[0]), lay(y, ins[1])), g.last)
    def Add(self, at, i, ins): return self.pair(i, ins, lambda x, y: x + y)
    def Sub(self, at, i, ins): return self.pair(i, ins, lambda x, y: x - y)
    def Mul(self, at, i, ins): return self.pair(i, ins, lambda x, y: x * y)
    def Div(self, at, i, ins): return self.pair(i, ins, lambda x, y: x / y)
    def Pow(self, at, i, ins): return self.pair(i, ins, lambda x, y: x ** y)
    def Sqrt(self, at, i, ins): return V(mx.sqrt(i[0].a), i[0].last)
    def Relu(self, at, i, ins): return V(mx.maximum(i[0].a, 0), i[0].last)
    def Sigmoid(self, at, i, ins): return V(mx.sigmoid(i[0].a), i[0].last)
    def HardSigmoid(self, at, i, ins): return V(mx.clip(i[0].a * at.get("alpha", 0.2) + at.get("beta", 0.5), 0, 1), i[0].last)
    def HardSwish(self, at, i, ins): return V(i[0].a * mx.clip(i[0].a / 6 + 0.5, 0, 1), i[0].last)
    def Erf(self, at, i, ins): return V(mx.erf(i[0].a), i[0].last)
    def Identity(self, at, i, ins): return i[0]
    def LayerNormalization(self, at, i, ins): return V(mx.fast.layer_norm(i[0].nchw(), i[1], i[2], at.get("epsilon", 1e-5)))

    # ── 모양 ──
    # 모양 값은 정수 목록으로 들고 다닌다(하나짜리도 목록)
    def Shape(self, at, i, ins): return i[0].size()
    def Reshape(self, at, i, ins):
        if isinstance(i[0], list): return i[0]
        x = i[0].nchw() if isinstance(i[0], V) else i[0]; y = x.reshape([x.shape[k] if d == 0 else d for k, d in enumerate(i[1])])
        return V(y) if isinstance(i[0], V) else y
    def Transpose(self, at, i, ins): return V(i[0].nchw().transpose(*at["perm"]))
    def Unsqueeze(self, at, i, ins): return V(mx.expand_dims(i[0].nchw(), at.get("axes") or i[1])) if isinstance(i[0], V) else i[0]
    def Squeeze(self, at, i, ins): return V(i[0].nchw().squeeze(at.get("axes") or i[1])) if isinstance(i[0], V) else i[0]
    def Gather(self, at, i, ins): return V(i[0].nchw()[i[1][0]]) if isinstance(i[0], V) else [i[0][k] for k in i[1]]
    def Cast(self, at, i, ins): return [int(k) for k in i[0]] if at["to"] == 7 else i[0]
    def Slice(self, at, i, ins):
        starts, ends = (at["starts"], at["ends"]) if "starts" in at else i[1:3]
        axes = at.get("axes") or (i[3] if len(i) > 3 else range(len(starts)))
        if not isinstance(i[0], V): return i[0][starts[0]:ends[0]]
        x = i[0].nchw(); cut = [slice(None)] * x.ndim
        for s, e, d in zip(starts, ends, axes): cut[d] = slice(s, min(e, x.shape[d]))
        return V(x[tuple(cut)])
    def Concat(self, at, i, ins):
        if not isinstance(i[0], V): return sum(i, [])
        if all(x.last for x in i): return V(mx.concatenate([x.a for x in i], (0, 3, 1, 2)[at["axis"]]), True)
        return V(mx.concatenate([x.nchw() for x in i], at["axis"]))
    def ReduceMean(self, at, i, ins):
        x, axes = i[0].nchw(), at["axes"]
        if i[0].valid is not None and [a % x.ndim for a in axes] != [x.ndim - 1]: raise ValueError("ReduceMean") # 폭 방향 평균이면 채운 자리를 빼야 한다
        return V(x.mean(axes, keepdims=bool(at.get("keepdims", 1))))
    def MatMul(self, at, i, ins): return V(mx.matmul(*(x.nchw() if isinstance(x, V) else x for x in i)))
    def Softmax(self, at, i, ins):
        x = i[0].nchw(); seen = mx.arange(x.shape[-1]) < i[0].valid[:, None]
        return V(mx.softmax(mx.where(seen[:, None, None, :], x, mx.array(-mx.inf)), -1, precise=True))

# ── 주고받기 ──

LINE = mx.array([v / 127.5 - 1 for v in range(256)])
PAGE = mx.array([[(v / 255 - m) / s for m, s in zip(MEAN, STD)] for v in range(256)])
models, jobs, out = {}, queue.Queue(), os.fdopen(os.dup(1), "wb")

def send(head, *values):
    data = b"".join(bytes(memoryview(v)) for v in values)
    text = json.dumps({**head, "bytes": len(data)}).encode()
    out.write(struct.pack("<I", len(text)) + text + data); out.flush()

def receive():
    src = sys.stdin.buffer
    # 부모가 끝나 입력이 어디서 끊기든 따라 끝난다
    try:
        while True:
            job = json.loads(src.read(struct.unpack("<I", src.read(4))[0])); job["rgb"] = src.read(job["bytes"]); jobs.put(job)
    finally: os._exit(0)

waiting = []

def take(block):
    """한 번에 읽을 일을 고른다 — 가장 오래 기다린 줄이 드는 폭에, 그보다 좁은 줄을 넓은 것부터 채운다"""
    if block and not waiting: waiting.append(jobs.get())
    while not jobs.empty(): waiting.append(jobs.get())
    if not waiting: return None
    a = waiting[0]
    if a.get("height"): return 0, [waiting.pop(0)]
    wide = next((w for w in WIDTHS if w >= a["width"]), (a["width"] + 31) // 32 * 32)
    fits = sorted((j for j in waiting[1:] if not j.get("height") and j["key"] == a["key"] and j["width"] <= wide), key=lambda j: -j["width"])
    same = [a] + fits[:max(1, AREA // wide) - 1]
    for j in same: waiting.remove(j)
    return wide, same

def launch(work):
    wide, same = work; a = same[0]
    try:
        if a["key"] not in models: models[a["key"]] = Model(a["source"])
        run = models[a["key"]].run
        if not wide:
            # 채널은 BGR 순서로 넣는다
            page = mx.array(memoryview(a["rgb"])).reshape(1, a["height"], a["width"], 3)[..., ::-1]
            r = [run(mx.stack([PAGE[:, c][page[..., c]] for c in range(3)], -1))]
        else:
            n = max(1, AREA // wide); lines = []
            for j in same: lines.append(mx.pad(LINE[mx.array(memoryview(j["rgb"])).reshape(HEIGHT, j["w"], 3)[..., ::-1]], [(0, 0), (0, wide - j["w"]), (0, 0)]))
            x = mx.stack(lines + [mx.zeros((HEIGHT, wide, 3))] * (n - len(same)))
            r = run(x, mx.array([j["width"] for j in same] + [320] * (n - len(same))))
        mx.async_eval(*r)
        return same, r
    except Exception as e: return same, e

def finish(same, r):
    try:
        if isinstance(r, Exception): raise r
        mx.eval(*r)
        if len(r) == 1: return send({"id": same[0]["id"]}, r[0])
        # 1.01: 실제 줄 3,668개에서 1·2위 비의 로그가 CPU 와 최대 0.0008 달랐다. 그 열두 배다 (WebGPU 는 engine-decode topSteps 의 1.04)
        best, p, second, steps = r; close = p <= second * 1.01
        for k, (j, T) in enumerate(zip(same, steps.tolist())):
            send({"id": j["id"], "T": T, "C": models[j["key"]].classes, "close": close[k, :T].any().item()}, mx.contiguous(best[k, :T]), mx.contiguous(p[k, :T]))
    except Exception as e:
        for j in same: send({"id": j["id"], "error": "%s: %s" % (type(e).__name__, e)})

threading.Thread(target=receive, daemon=True).start()
flight = None
while True:
    # GPU 가 한 묶음을 읽는 동안 다음 묶음을 맡겨 둔다
    work = take(flight is None)
    after = launch(work) if work else None
    if flight: finish(*flight)
    flight = after
`
