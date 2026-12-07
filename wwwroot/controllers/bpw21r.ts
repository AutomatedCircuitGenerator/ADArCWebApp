import {Controller} from "./controller";
import {PinState} from "@lib/avr8js";

export class BPW21R extends Controller {
    private light = 0;
    private sensitivity = 50;
    private supply = 5;
    private running = false;

    override update(state: Record<string, any>) {
        this.light = this.clamp(state.light, 0, 100, this.light);
        this.sensitivity = this.clamp(state.sensitivity, 0, 100, this.sensitivity);
        this.supply = this.clamp(state.supply, 3.3, 5, this.supply);
        this.apply();
    }

    setSensitivity(value: number) {
        this.sensitivity = this.clamp(value, 0, 100, this.sensitivity);
        this.apply();
    }

    setup() {
        this.running = true;
        this.apply();
    }

    cleanup() {
        this.running = false;
        this.element?.querySelector(".photodiode-detected")?.setAttribute("fill", "#31382d");
    }

    private clamp(value: unknown, min: number, max: number, fallback: number) {
        return typeof value === "number" && Number.isFinite(value)
            ? Math.max(min, Math.min(max, value)) : fallback;
    }

    private apply() {
        if (!this.running) return;
        const detected = this.light > 0 && this.light >= 100 - this.sensitivity;
        // Comparator sensitivity changes DO's threshold, independently of AO.
        this.pins.analog_out[0].analog.voltage = this.supply * (1 - this.light / 100);
        this.pins.digital_out[0].digital.state = detected ? PinState.Low : PinState.High;
        this.element?.querySelector(".photodiode-detected")
            ?.setAttribute("fill", detected ? "#70eb52" : "#31382d");
    }
}
