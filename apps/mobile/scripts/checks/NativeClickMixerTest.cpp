#include "click-mixer.hpp"

#include <cassert>
#include <iostream>
#include <string>

using fmr::ClickEvent;

static void checkMix(int rate) {
    // Same count-in and tempo as NativeClickRenderTest.swift. Each sub-division
    // is 37.5 ms and several buffers have longer decays.
    constexpr int block = 512;
    constexpr double lead = 0.100;
    constexpr double beat = 60.0 / 400;
    constexpr double mainStart = lead + 4 * beat;
    constexpr double end = mainStart + 8 * 4 * beat;
    const int length = static_cast<int>(std::round(rate * end));
    std::vector<ClickEvent> events;
    for (int i = 0; i < 4; ++i) events.push_back({lead + i * beat, 3});
    for (int i = 0; i < 128; ++i) {
        const int kind = i % 16 == 0 ? 0 : (i % 4 == 0 ? 1 : 2);
        events.push_back({mainStart + i * beat / 4, kind});
    }

    // Check the onset and decay of each isolated click. Sum them so comparison
    // against the full real-time mixer catches a dropped or overwritten tail.
    std::vector<float> expected(length);
    int overlap = 0;
    for (auto event : events) {
        int first = -1;
        int last = -1;
        const int start = static_cast<int>(event.atTimeSec * rate);
        const double duration = fmr::durationFor(event.kind);
        for (int frame = (start / block) * block;
             frame < std::min(length, start + static_cast<int>(rate * duration) + 2);
             frame += block) {
            const int size = std::min(block, length - frame);
            float mono[block] = {};
            fmr::mixClicks({event}, mono, size, 1, rate, static_cast<double>(frame) / rate, 1);
            for (int i = 0; i < size; ++i) {
                if (std::abs(mono[i]) < 1e-7F) continue;
                if (first < 0) first = frame + i;
                last = frame + i;
                if (expected[frame + i] != 0) ++overlap;
                expected[frame + i] += mono[i];
            }
        }
        assert(first >= start && first <= start + 2);
        assert(std::abs(last - (event.atTimeSec + duration) * rate) <= 2);
    }
    assert(overlap > 0);
    float maxError = 0;
    float peak = 0;
    for (int frame = 0; frame < length; frame += block) {
        const int size = std::min(block, length - frame);
        float stereo[block * 2] = {};
        fmr::mixClicks(events, stereo, size, 2, rate, static_cast<double>(frame) / rate, 1);
        for (int i = 0; i < size * 2; ++i) {
            peak = std::max(peak, std::abs(stereo[i]));
            maxError = std::max(maxError, std::abs(stereo[i] - expected[frame + i / 2]));
        }
    }
    assert(peak < 1 && peak > 0.4F);
    assert(maxError < 0.00002F);
    std::cout << "Android mixer " << rate << " Hz, 4 + 128 clicks, frames/sub " << rate * beat / 4
              << ", mixed frames " << overlap << ", peak " << peak << ", max error " << maxError << '\n';
}

// Render the app's complete batch, including silence after the final click.
// The JS verifier checks the resulting PCM against the source meter.
static void renderBatch() {
    int rate, count;
    double end;
    std::cin >> rate >> end >> count;
    assert(std::cin && (rate == 44100 || rate == 48000 || rate == 96000));
    assert(end > 0 && end <= 60 && count >= 0 && count <= 10000);
    std::vector<ClickEvent> events(count);
    for (auto& event : events) {
        std::cin >> event.atTimeSec >> event.kind;
        assert(std::cin && event.atTimeSec >= 0 && event.atTimeSec <= end);
        assert(event.kind >= 0 && event.kind <= 3);
    }
    const int length = static_cast<int>(std::round(rate * end));
    constexpr int block = 512;
    for (int frame = 0; frame < length; frame += block) {
        const int size = std::min(block, length - frame);
        float samples[block] = {};
        fmr::mixClicks(events, samples, size, 1, rate, static_cast<double>(frame) / rate, 1);
        std::cout.write(reinterpret_cast<const char*>(samples), sizeof(float) * size);
    }
}

int main(int argc, char* argv[]) {
    if (argc == 2 && std::string(argv[1]) == "--batch") {
        renderBatch();
        return 0;
    }
    for (int rate : {44100, 48000, 96000}) checkMix(rate);
}
