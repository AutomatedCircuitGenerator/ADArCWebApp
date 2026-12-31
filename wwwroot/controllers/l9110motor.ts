import { Controller } from "@controllers/controller";
import { PinState } from "@lib/avr8js";
import { PwmChannel, Timer } from "../boards/board";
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
    private motorADutyCycle: number;
    private motorBDutyCycle: number;
    private a1aSignal: PwmSignal;
    private a1bSignal: PwmSignal;
    private b1aSignal: PwmSignal;
    private b1bSignal: PwmSignal;

    setup() {
        this.motorADirection = MotorDirection.OFF;
        this.motorBDirection = MotorDirection.OFF;
        this.motorADutyCycle = 0;
        this.motorBDutyCycle = 0;

        this.a1aSignal = this.createPwmSignal();
        this.a1bSignal = this.createPwmSignal();
        this.b1aSignal = this.createPwmSignal();
        this.b1bSignal = this.createPwmSignal();

        this.pins["a-1a"][0].digital.addListener((state) => this.onSignalChange(state, this.a1aSignal, this.pins["a-1a"][0].timer, this.pins["a-1a"][0].pwmChannel));
        this.pins["a-1b"][0].digital.addListener((state) => this.onSignalChange(state, this.a1bSignal, this.pins["a-1b"][0].timer, this.pins["a-1b"][0].pwmChannel));
        this.pins["b-1a"][0].digital.addListener((state) => this.onSignalChange(state, this.b1aSignal, this.pins["b-1a"][0].timer, this.pins["b-1a"][0].pwmChannel));
        this.pins["b-1b"][0].digital.addListener((state) => this.onSignalChange(state, this.b1bSignal, this.pins["b-1b"][0].timer, this.pins["b-1b"][0].pwmChannel));
    }

    cleanup() {
        this.motorADutyCycle = 0;
        this.motorBDutyCycle = 0;
        this.motorADirection = MotorDirection.OFF;
        this.motorBDirection = MotorDirection.OFF;
        this.renderSvg();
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

    private onSignalChange(state: PinState, signal: PwmSignal, timer?: Timer, pwmChannel?: PwmChannel) {
        const period = timer && pwmChannel ? timer.getPwmPeriodForChannel(pwmChannel) : 0;
        console.log(
            "onSignalChange called:",
            state,
            "Channel:",
            pwmChannel
        );
        // Handle normal digitalWrite() signals
        if (period <= 0) {
            signal.dutyCycle = state === PinState.High ? 1 : 0;
            signal.lastState = state;
            this.updateMotorA();
            this.updateMotorB();
            this.renderSvg();
            return;
        }

        const currentCycle = AVRRunner.getInstance().board.cpu.cycles;

        if (state === PinState.High) {
            signal.previousRisingEdgeCycle = currentCycle;
            if (signal.isFirstRisingEdge) {
                signal.dutyCycle = 0;
                signal.isFirstRisingEdge = false;
            } else {
                signal.dutyCycle = Math.max((period - (currentCycle - signal.previousFallingEdgeCycle)) / period, 0);
            }
        } else if (state === PinState.Low) {
            if (signal.lastState === PinState.High) {
                signal.previousFallingEdgeCycle = currentCycle;
                signal.dutyCycle = Math.min((currentCycle - signal.previousRisingEdgeCycle) / period, 1);
            }
        }

        signal.lastState = state;
        AVRRunner.getInstance().board.cpu.addClockEvent(() => this.watchDog(signal, state, currentCycle), Math.max(1, period - 3));
        this.updateMotorA();
        this.updateMotorB();
        this.renderSvg();
    }

    private watchDog(signal: PwmSignal, lastState: PinState, lastStateCycle: number) {
        if (lastState === PinState.High && signal.previousFallingEdgeCycle <= lastStateCycle) {
            signal.dutyCycle = 1;
        } else if (lastState === PinState.Low && signal.previousRisingEdgeCycle <= lastStateCycle) {
            signal.dutyCycle = 0;
        }
        this.updateMotorA();
        this.updateMotorB();
        this.renderSvg();
    }

    private updateMotorA() {
        const a1aDuty = this.a1aSignal.dutyCycle;
        const a1bDuty = this.a1bSignal.dutyCycle;
        if (a1aDuty > 0 && a1bDuty === 0) {
            this.motorADirection = MotorDirection.FORWARD;
            this.motorADutyCycle = a1aDuty;
        } else if (a1aDuty === 0 && a1bDuty > 0) {
            this.motorADirection = MotorDirection.REVERSE;
            this.motorADutyCycle = a1bDuty;
        } else {
            this.motorADirection = MotorDirection.OFF;
            this.motorADutyCycle = 0;
        }
        console.log("Motor A:", MotorDirection[this.motorADirection], "Duty:", this.motorADutyCycle);
    }

    private updateMotorB() {
        const b1aDuty = this.b1aSignal.dutyCycle;
        const b1bDuty = this.b1bSignal.dutyCycle;
        if (b1aDuty > 0 && b1bDuty === 0) {
            this.motorBDirection = MotorDirection.FORWARD;
            this.motorBDutyCycle = b1aDuty;
        } else if (b1aDuty === 0 && b1bDuty > 0) {
            this.motorBDirection = MotorDirection.REVERSE;
            this.motorBDutyCycle = b1bDuty;
        } else {
            this.motorBDirection = MotorDirection.OFF;
            this.motorBDutyCycle = 0;
        }
        console.log("Motor B:", MotorDirection[this.motorBDirection], "Duty:", this.motorBDutyCycle);
    }

    private renderMotorAnimation(groupId: string, animationId: string, dutyCycle: number, direction: MotorDirection) {
        let animation = this.element.querySelector(`#${animationId}`);
        // Stop the motor
        if (dutyCycle <= 0 || direction === MotorDirection.OFF) {
            animation?.remove();
            return;
        }
        // Find the motor group in SVG
        const motorGroup = this.element.querySelector(`#${groupId}`);
        if (!motorGroup) {
            console.warn(`Cannot find SVG group: ${groupId}`);
            return;
        }
        // Create animation if it doesn't exist
        if (!animation) {
            animation = document.createElementNS("http://www.w3.org/2000/svg", "animateTransform");
            animation.setAttribute("id", animationId);
            animation.setAttribute("attributeName", "transform");
            animation.setAttribute("type", "translate");
            animation.setAttribute("additive", "sum");
            animation.setAttribute("from", "0 0");
            animation.setAttribute("to", "0 5");
            animation.setAttribute("keyTimes", "0;0.5;1");
            animation.setAttribute("values", "0 0; 0 5; 0 0");
            animation.setAttribute("repeatCount", "indefinite");
            motorGroup.appendChild(animation);
        }
        // Calculate animation speed
        const speed = 1 - 0.9 * dutyCycle;
        const currentDuration = Number(animation.getAttribute("dur")?.replace("s", "") ?? 0);
        // Only update when speed changes significantly
        animation.setAttribute("dur", `${speed.toFixed(2)}s`);
    }

    private renderSvg() {
        this.renderMotorAnimation("g89", "motorAAnimation", this.motorADutyCycle, this.motorADirection);
        this.renderMotorAnimation("dcMotorGroup", "motorBAnimation", this.motorBDutyCycle, this.motorBDirection);
    }
}
