// Auxiliar de IA local de Trama. Carga un modelo GGUF con llama.cpp, en CPU, y contesta por la salida estándar.
//
// No abre puertos ni archivos aparte del modelo, no enlaza ninguna biblioteca de red y no ejecuta nada. Recibe una orden por
// línea en JSON y devuelve una línea por respuesta. El contenido solo pasa por ahí: nunca en argumentos ni en registros.
//
//   trama-ia --nivel                                     → dice qué variante admite este procesador
//   trama-ia --modelo <gguf> --contexto 2048 --hilos 4   → {"event":"ready",…} y a la espera
//
//   {"op":"count","id":"1","texts":["…"]}                → {"id":"1","tokens":[12]}
//   {"op":"generate","id":"2","prefix":[…],"content":[…],"grammar":"…","maxTokens":160}
//                                                        → {"id":"2","event":"output","tokens":8} … {"id":"2","text":"…","stop":"end",…}
//   {"op":"cancel","id":"2"}                             → {"id":"2","stop":"cancelled"}
//
// Si la entrada se cierra, termina: aunque Trama muera de golpe, no queda ningún proceso.
#include "llama.h"

#include <nlohmann/json.hpp>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <iostream>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#if defined(_WIN32)
#define NOMINMAX
#include <windows.h>
#include <psapi.h>
#include <fcntl.h>
#include <io.h>
#include <shellapi.h>
#else
#include <sys/resource.h>
#include <unistd.h>
#endif
#if defined(__linux__)
#include <sys/prctl.h>
#include <csignal>
#include <fstream>
#endif
#if defined(__APPLE__)
#include <mach/mach.h>
#endif
#if defined(_M_X64) && defined(_MSC_VER)
#include <intrin.h>
#endif

using json = nlohmann::json;
using clock_type = std::chrono::steady_clock;

namespace {

constexpr size_t MAX_LINE = 4 * 1024 * 1024;

std::mutex out_mutex;
void send(const json & message) {
    // Un carácter a medias se sustituye: la línea siempre es JSON y UTF-8 válidos.
    const std::string line = message.dump(-1, ' ', false, json::error_handler_t::replace) + "\n";
    std::lock_guard<std::mutex> lock(out_mutex);
    if (std::fwrite(line.data(), 1, line.size(), stdout) != line.size() || std::fflush(stdout) != 0) std::_Exit(0);
}
int64_t ms_since(clock_type::time_point start) {
    return std::chrono::duration_cast<std::chrono::milliseconds>(clock_type::now() - start).count();
}

/// Memoria de este proceso. `anon` es la que no se puede devolver al disco: el modelo mapeado, sí.
json memory() {
#if defined(_WIN32)
    PROCESS_MEMORY_COUNTERS_EX m = {};
    GetProcessMemoryInfo(GetCurrentProcess(), reinterpret_cast<PROCESS_MEMORY_COUNTERS *>(&m), sizeof(m));
    return {{"peak", uint64_t(m.PeakWorkingSetSize)}, {"anon", uint64_t(m.PrivateUsage)}};
#elif defined(__APPLE__)
    rusage usage = {};
    getrusage(RUSAGE_SELF, &usage);
    task_vm_info_data_t info = {};
    mach_msg_type_number_t count = TASK_VM_INFO_COUNT;
    task_info(mach_task_self(), TASK_VM_INFO, reinterpret_cast<task_info_t>(&info), &count);
    return {{"peak", uint64_t(usage.ru_maxrss)}, {"anon", uint64_t(info.phys_footprint)}};
#else
    uint64_t peak = 0, anon = 0;
    std::ifstream status("/proc/self/status");
    for (std::string line; std::getline(status, line);) {
        if (line.rfind("VmHWM:", 0) == 0) peak = std::strtoull(line.c_str() + 6, nullptr, 10) * 1024;
        if (line.rfind("RssAnon:", 0) == 0) anon = std::strtoull(line.c_str() + 8, nullptr, 10) * 1024;
    }
    return {{"peak", peak}, {"anon", anon}};
#endif
}

/// Variante más rápida que admiten el procesador y el sistema. En ARM solo hay una.
const char * level() {
#if defined(__x86_64__)
    __builtin_cpu_init();
    return __builtin_cpu_supports("avx2") && __builtin_cpu_supports("fma") && __builtin_cpu_supports("bmi2") && __builtin_cpu_supports("f16c") ? "avx2" : "base";
#elif defined(_M_X64)
    int r[4];
    __cpuid(r, 0);
    if (r[0] < 7) return "base";
    __cpuid(r, 1);
    const bool fma = r[2] & (1 << 12), osxsave = r[2] & (1 << 27), f16c = r[2] & (1 << 29);
    __cpuidex(r, 7, 0);
    const bool avx2 = r[1] & (1 << 5), bmi2 = r[1] & (1 << 8);
    return fma && osxsave && f16c && avx2 && bmi2 && (_xgetbv(0) & 6) == 6 ? "avx2" : "base";
#else
    return "base";
#endif
}

/// Texto que va al modelo. Solo las marcas de la plantilla son especiales: las que traiga un diff se leen como letras.
struct Segment {
    std::string text;
    bool special;
};
std::vector<Segment> segments(const json & list) {
    std::vector<Segment> out;
    for (const auto & s : list) out.push_back({s.at("text").get<std::string>(), s.value("special", false)});
    return out;
}

class Engine {
  public:
    std::atomic<bool> stop{false};

    Engine(const std::string & path, uint32_t n_ctx, int threads, bool repack) {
        llama_model_params mp = llama_model_default_params();
        mp.n_gpu_layers = 0;
        // Los pesos se reordenan al leerlos para que el procesador vaya mucho más rápido. Con el archivo además mapeado
        // ocuparían el doble; así solo hay una copia. Mapeado y sin reordenar va más lento, pero el sistema puede soltarlo.
        mp.load_mode = repack ? LLAMA_LOAD_MODE_NONE : LLAMA_LOAD_MODE_MMAP;
        mp.use_extra_bufts = repack;
        model = llama_model_load_from_file(path.c_str(), mp);
        if (!model) throw std::runtime_error("model");
        vocab = llama_model_get_vocab(model);

        llama_context_params cp = llama_context_default_params();
        cp.n_ctx = n_ctx;
        cp.n_batch = cp.n_ubatch = 256;
        cp.n_seq_max = 1;
        cp.n_threads = cp.n_threads_batch = threads;
        cp.abort_callback = [](void * self) { return static_cast<Engine *>(self)->stop.load(); };
        cp.abort_callback_data = this;
        ctx = llama_init_from_model(model, cp);
        if (!ctx) throw std::runtime_error("context");
        batch = llama_batch_ext_init(ctx);
    }
    ~Engine() {
        llama_batch_ext_free(batch);
        llama_free(ctx);
        llama_model_free(model);
    }

    uint32_t context() const { return llama_n_ctx(ctx); }

    std::vector<llama_token> tokenize(const std::string & text, bool special) const {
        if (text.empty()) return {};
        std::vector<llama_token> out(text.size() + 8);
        int n = llama_tokenize(vocab, text.data(), int(text.size()), out.data(), int(out.size()), false, special);
        if (n < 0) {
            out.resize(size_t(-n));
            n = llama_tokenize(vocab, text.data(), int(text.size()), out.data(), int(out.size()), false, special);
        }
        out.resize(size_t(std::max(n, 0)));
        return out;
    }
    std::vector<llama_token> tokenize(const std::vector<Segment> & list) const {
        std::vector<llama_token> out;
        for (const auto & s : list) {
            const auto part = tokenize(s.text, s.special);
            out.insert(out.end(), part.begin(), part.end());
        }
        return out;
    }

    json generate(const json & request, const std::string & id) {
        const auto start = clock_type::now();
        // Las instrucciones no cambian entre peticiones: se calculan una vez, siempre en los mismos trozos, para que la
        // respuesta sea la misma en frío y en caliente.
        const auto prefix = tokenize(segments(request.at("prefix")));
        const auto content = tokenize(segments(request.at("content")));
        const int limit = request.at("maxTokens").get<int>();
        const int total = int(prefix.size() + content.size());
        if (prefix.empty() || content.empty() || limit < 1 || uint32_t(total + limit) > context())
            return {{"id", id}, {"error", "context"}, {"promptTokens", total}};

        const std::string grammar = request.value("grammar", "");
        llama_sampler * rules = grammar.empty() ? nullptr : llama_sampler_init_grammar(vocab, grammar.c_str(), "root");
        if (!grammar.empty() && !rules) return {{"id", id}, {"error", "grammar"}};
        const float penalty = request.value("repeatPenalty", 1.0f);
        llama_sampler * repeats = penalty == 1.0f ? nullptr : llama_sampler_init_penalties(llama_vocab_n_tokens(vocab), 64, penalty, 0.0f, 0.0f);

        std::string text, stop_reason = "length";
        int made = 0;
        const bool warm = reuse(prefix);
        bool ok = warm || decode(prefix, 0, false);
        if (ok && !warm) remember(prefix);
        ok = ok && decode(content, int(prefix.size()), true);
        const int64_t prompt_ms = ms_since(start);
        const auto writing = clock_type::now();
        auto told = writing;
        while (ok && made < limit) {
            const llama_token token = pick(rules, repeats);
            if (token < 0) {
                ok = false;
                break;
            }
            if (llama_vocab_is_eog(vocab, token)) {
                stop_reason = "end";
                break;
            }
            char piece[256];
            const int n = llama_token_to_piece(vocab, token, piece, sizeof(piece), 0, false);
            if (n > 0) text.append(piece, size_t(n));
            made++;
            if (made < limit) ok = decode({token}, total + made - 1, true);
            if (ms_since(told) >= 200) {
                told = clock_type::now();
                send({{"id", id}, {"event", "output"}, {"tokens", made}});
            }
        }
        if (rules) llama_sampler_free(rules);
        if (repeats) llama_sampler_free(repeats);
        const bool cancelled = stop.load();
        if (!ok || cancelled) {
            forget();
            if (cancelled) return {{"id", id}, {"stop", "cancelled"}};
            return {{"id", id}, {"error", "decode"}};
        }
        return {{"id", id},           {"text", text},          {"stop", stop_reason},           {"promptTokens", total}, {"cachedTokens", warm ? int(prefix.size()) : 0},
                {"outputTokens", made}, {"promptMs", prompt_ms}, {"outputMs", ms_since(writing)}, {"memory", memory()}};
    }

  private:
    llama_model * model = nullptr;
    const llama_vocab * vocab = nullptr;
    llama_context * ctx = nullptr;
    llama_batch_ext * batch = nullptr;
    std::vector<llama_token> cached;
    std::vector<uint8_t> state;
    std::vector<llama_token_data> candidates;

    void forget() {
        llama_memory_clear(llama_get_memory(ctx), true);
        cached.clear();
        state.clear();
    }
    /// Lo ya calculado de las instrucciones se guarda aparte, en memoria. Recortarlo del contexto no vale para todos: un
    /// modelo con estado recurrente mezcla lo viejo con lo nuevo, y solo se puede volver atrás desde una copia.
    void remember(const std::vector<llama_token> & prefix) {
        state.resize(llama_state_seq_get_size(ctx, 0));
        if (!state.empty() && llama_state_seq_get_data(ctx, state.data(), state.size(), 0) == state.size()) cached = prefix;
        else state.clear();
    }
    bool reuse(const std::vector<llama_token> & prefix) {
        if (cached == prefix && !state.empty()) {
            llama_memory_clear(llama_get_memory(ctx), true);
            if (llama_state_seq_set_data(ctx, state.data(), state.size(), 0) > 0) return true;
        }
        forget();
        return false;
    }
    /// El más probable que admita la gramática. Comprobarla con todo el vocabulario es lo que más cuesta de cada paso, así
    /// que se prueba con el favorito, que casi siempre vale, y si no con cada vez más, de mayor a menor. -1 si no hay ninguno.
    llama_token pick(llama_sampler * rules, llama_sampler * repeats) {
        const float * logits = llama_get_logits_ith(ctx, -1);
        const size_t vocabulary = size_t(llama_vocab_n_tokens(vocab));
        candidates.resize(vocabulary);
        for (size_t i = 0; i < vocabulary; i++) candidates[i] = {llama_token(i), std::isfinite(logits[i]) ? logits[i] : -INFINITY, 0.0f};
        if (repeats) {
            llama_token_data_array all = {candidates.data(), candidates.size(), -1, false};
            llama_sampler_apply(repeats, &all);
        }
        const auto higher = [](const llama_token_data & a, const llama_token_data & b) { return a.logit != b.logit ? a.logit > b.logit : a.id < b.id; };
        size_t done = 0;
        for (const size_t size : {size_t(1), size_t(64), vocabulary}) {
            const auto from = candidates.begin() + std::ptrdiff_t(done);
            const auto to = candidates.begin() + std::ptrdiff_t(std::min(size, vocabulary));
            if (from >= to) continue;
            // Lo ya descartado queda delante y no se vuelve a mirar.
            if (size == 1) std::iter_swap(from, std::min_element(from, candidates.end(), higher));
            else if (to != candidates.end()) std::nth_element(from, to, candidates.end(), higher);
            llama_token_data_array some = {&*from, size_t(to - from), -1, false};
            if (rules) llama_sampler_apply(rules, &some);
            const auto best = std::min_element(from, to, higher);
            if (std::isfinite(best->logit)) {
                if (rules) llama_sampler_accept(rules, best->id);
                if (repeats) llama_sampler_accept(repeats, best->id);
                return best->id;
            }
            done = std::min(size, vocabulary);
        }
        return -1;
    }
    bool decode(const std::vector<llama_token> & tokens, int position, bool last) {
        const size_t step = llama_n_batch(ctx);
        for (size_t at = 0; at < tokens.size(); at += step) {
            if (stop.load()) return false;
            const size_t end = std::min(at + step, tokens.size());
            llama_batch_ext_clear(batch);
            for (size_t i = at; i < end; i++) {
                const int32_t row = llama_batch_ext_add_token(batch, 0, tokens[i]);
                const llama_pos pos = position + llama_pos(i);
                if (row < 0 || !llama_batch_ext_set_pos(batch, row, &pos)) return false;
                if (last && i + 1 == tokens.size()) llama_batch_ext_set_output_logits(batch, row, true);
            }
            if (llama_process(ctx, LLAMA_PROCESS_TYPE_DECODE, batch) != 0) return false;
        }
        return true;
    }
};

/// Lee la entrada en otro hilo: una cancelación tiene que llegar mientras se genera.
struct Inbox {
    std::mutex mutex;
    std::condition_variable ready;
    std::deque<json> queue;
    std::string running;
    std::vector<std::string> cancelled;

    void listen(Engine & engine) {
        for (std::string line; std::getline(std::cin, line);) {
            if (line.size() > MAX_LINE) std::_Exit(3);
            json message = json::parse(line, nullptr, false);
            if (!message.is_object() || !message.value("id", json()).is_string() || !message.value("op", json()).is_string()) std::_Exit(3);
            std::lock_guard<std::mutex> lock(mutex);
            if (message["op"] == "cancel") {
                const std::string id = message["id"];
                if (id == running) engine.stop = true;
                else cancelled.push_back(id);
                continue;
            }
            queue.push_back(std::move(message));
            ready.notify_one();
        }
        // Trama ha cerrado la entrada o ya no existe. No hay nada que guardar.
        std::_Exit(0);
    }
    json next(Engine & engine) {
        std::unique_lock<std::mutex> lock(mutex);
        running.clear();
        ready.wait(lock, [&] { return !queue.empty(); });
        json message = std::move(queue.front());
        queue.pop_front();
        running = message["id"];
        const auto found = std::find(cancelled.begin(), cancelled.end(), running);
        engine.stop = found != cancelled.end();
        if (found != cancelled.end()) cancelled.erase(found);
        return message;
    }
};

int run(const std::vector<std::string> & args) {
    std::string model;
    int threads = 2, context = 2048;
    bool repack = false;
    for (size_t i = 1; i < args.size(); i++) {
        if (args[i] == "--nivel") {
            std::printf("%s\n", level());
            return 0;
        }
        if (args[i] == "--reordenar") repack = true;
        else if (i + 1 < args.size() && args[i] == "--modelo") model = args[++i];
        else if (i + 1 < args.size() && args[i] == "--hilos") threads = std::atoi(args[++i].c_str());
        else if (i + 1 < args.size() && args[i] == "--contexto") context = std::atoi(args[++i].c_str());
        else return 2;
    }
    if (model.empty() || threads < 1 || threads > 64 || context < 256 || context > 32768) return 2;

    const auto start = clock_type::now();
    // Ni avisos ni volcados: podrían llevar contenido.
    llama_log_set([](ggml_log_level, const char *, void *) {}, nullptr);
    llama_backend_init();
    try {
        Engine engine(model, uint32_t(context), threads, repack);
        send({{"event", "ready"}, {"level", level()}, {"context", engine.context()}, {"threads", threads}, {"loadMs", ms_since(start)}, {"memory", memory()}});
        Inbox inbox;
        std::thread([&] { inbox.listen(engine); }).detach();
        for (;;) {
            const json request = inbox.next(engine);
            const std::string id = request["id"];
            try {
                if (request["op"] == "count") {
                    json tokens = json::array();
                    for (const auto & text : request.at("texts")) tokens.push_back(engine.tokenize(text.get<std::string>(), false).size());
                    send({{"id", id}, {"tokens", tokens}});
                } else if (request["op"] == "generate") {
                    send(engine.generate(request, id));
                } else {
                    send({{"id", id}, {"error", "op"}});
                }
            } catch (const json::exception &) {
                send({{"id", id}, {"error", "request"}});
            }
        }
    } catch (const std::exception & error) {
        send({{"event", "failed"}, {"error", error.what()}});
        std::_Exit(1); // Un `return` esperaría al hilo que está leyendo la entrada, que no acaba nunca.
    }
}

} // namespace

#if defined(_WIN32)
int main() {
    // Sin ventanas de error, y los argumentos en UTF-8: la carpeta de instalación puede llevar tildes.
    SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX | SEM_NOOPENFILEERRORBOX);
    _setmode(_fileno(stdin), _O_BINARY);
    _setmode(_fileno(stdout), _O_BINARY);
    int count = 0;
    LPWSTR * wide = CommandLineToArgvW(GetCommandLineW(), &count);
    std::vector<std::string> args;
    for (int i = 0; i < count; i++) {
        const int size = WideCharToMultiByte(CP_UTF8, 0, wide[i], -1, nullptr, 0, nullptr, nullptr);
        std::string text(size_t(std::max(size - 1, 0)), '\0');
        WideCharToMultiByte(CP_UTF8, 0, wide[i], -1, text.data(), size, nullptr, nullptr);
        args.push_back(std::move(text));
    }
    LocalFree(wide);
    return run(args);
}
#else
int main(int argc, char ** argv) {
    // Un volcado de memoria llevaría el diff al disco.
    const rlimit none = {0, 0};
    setrlimit(RLIMIT_CORE, &none);
#if defined(__linux__)
    prctl(PR_SET_DUMPABLE, 0);
    prctl(PR_SET_PDEATHSIG, SIGKILL);
    if (getppid() == 1) return 0;
#endif
    return run(std::vector<std::string>(argv, argv + argc));
}
#endif
