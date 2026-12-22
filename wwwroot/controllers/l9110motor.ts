import { Controller } from "@controllers/controller";
import { PinState } from "@lib/avr8js";
import { Timer } from "../boards/board";
import { AVRRunner } from "@lib/execute";

enum MotorDirection {
    OFF,
    FORWARD,
    REVERSE
}

interface PwmSignal {
    dutyCycle: number;
    lastState: PinState;
    previousRisingEdgeCycle: number;
    previousFallingEdgeCycle: number;
    isFirstRisingEdge: boolean;
}

export class L9110Motor extends Controller {

    private motorADirection: MotorDirection;
    private motorBDirection: MotorDirection;
    private a1aSignal: PwmSignal;
    private a1bSignal: PwmSignal;
    private b1aSignal: PwmSignal;
    private b1bSignal: PwmSignal;

    setup() {
        this.motorADirection = MotorDirection.OFF;
        this.motorBDirection = MotorDirection.OFF;

        this.a1aSignal = this.createPwmSignal();
        this.a1bSignal = this.createPwmSignal();
        this.b1aSignal = this.createPwmSignal();
        this.b1bSignal = this.createPwmSignal();
        
        this.pins["a-1a"][0].digital.addListener(this.motorAListener.bind(this));
        this.pins["a-1b"][0].digital.addListener(this.motorAListener.bind(this));
        this.pins["b-1a"][0].digital.addListener(this.motorBListener.bind(this));
        this.pins["b-1b"][0].digital.addListener(this.motorBListener.bind(this));

        this.pins["a-1a"][0].digital.addListener((state) => this.onSignalChange(state, this.a1aSignal, this.pins["a-1a"][0].timer));
        this.pins["a-1b"][0].digital.addListener((state) => this.onSignalChange(state, this.a1bSignal, this.pins["a-1b"][0].timer));
        this.pins["b-1a"][0].digital.addListener((state) => this.onSignalChange(state, this.b1aSignal, this.pins["b-1a"][0].timer));
        this.pins["b-1b"][0].digital.addListener((state) => this.onSignalChange(state, this.b1bSignal, this.pins["b-1b"][0].timer));
    }

    private motorAListener(state: PinState) {
        const in1 = this.pins["a-1a"][0].digital.state;
        const in2 = this.pins["a-1b"][0].digital.state;

        if (in1 === PinState.Low && in2 === PinState.Low) {
            this.motorADirection = MotorDirection.OFF;
        }
        else if (in1 === PinState.High && in2 === PinState.Low) {
            this.motorADirection = MotorDirection.FORWARD;
        }
        else if (in1 === PinState.Low && in2 === PinState.High) {
            this.motorADirection = MotorDirection.REVERSE;
        }
        else {
            this.motorADirection = MotorDirection.OFF;
        }

        console.log("Motor A:", MotorDirection[this.motorADirection]);
    }

    private motorBListener(state: PinState) {
        const in1 = this.pins["b-1a"][0].digital.state;
        const in2 = this.pins["b-1b"][0].digital.state;

        if (in1 === PinState.Low && in2 === PinState.Low) {
            this.motorBDirection = MotorDirection.OFF;
        }
        else if (in1 === PinState.High && in2 === PinState.Low) {
            this.motorBDirection = MotorDirection.FORWARD;
        }
        else if (in1 === PinState.Low && in2 === PinState.High) {
            this.motorBDirection = MotorDirection.REVERSE;
        }
        else {
            this.motorBDirection = MotorDirection.OFF;
        }

        console.log("Motor B:", MotorDirection[this.motorBDirection]);
    }

    private createPwmSignal(): PwmSignal {
        return {
            dutyCycle: 0,
            lastState: PinState.Low,
            previousRisingEdgeCycle: 0,
            previousFallingEdgeCycle: 0,
            isFirstRisingEdge: true
        };
    }

    private onSignalChange(state: PinState, signal: PwmSignal, timer?: Timer) {
        if (!timer) {
            return;
        }
        const period = timer.getPwmPeriod();
        if (period <= 0) {
            return;
        }
        const currentCycle = AVRRunner.getInstance().board.cpu.cycles;
        if (state === PinState.High) {
            signal.previousRisingEdgeCycle = currentCycle;
            if (signal.isFirstRisingEdge) {
                signal.dutyCycle = 0;
                signal.isFirstRisingEdge = false;
            }
            else {
                signal.dutyCycle = Math.max((period - (currentCycle - signal.previousFallingEdgeCycle)) / period, 0);
            }
        }
        else if (state === PinState.Low) {
            if (signal.lastState === PinState.High) {
                signal.previousFallingEdgeCycle = currentCycle;
                signal.dutyCycle = Math.min((currentCycle - signal.previousRisingEdgeCycle) / period, 1);
            }
        }
        signal.lastState = state;

        // Schedule a watchdog check near the end of this PWM period.
        AVRRunner.getInstance().board.cpu.addClockEvent(() => this.watchDog(signal, state, currentCycle), Math.max(1, period - 3));
    }

    private watchDog(signal: PwmSignal, lastState: PinState, lastStateCycle: number) {
        if (
            lastState === PinState.High &&
            signal.previousFallingEdgeCycle <= lastStateCycle
        ) {
            signal.dutyCycle = 1;
        }
        else if (
            lastState === PinState.Low &&
            signal.previousRisingEdgeCycle <= lastStateCycle
        ) {
            signal.dutyCycle = 0;
        }
    }
}
