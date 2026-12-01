import type { Capitalizacion, TipoTasa } from './modelos';
import { D, Decimal, r2 } from '../../../shared/dominio/decimal';
import { diasEntre, establecerDia } from '../../../shared/dominio/fechas';
import { ErrorDeDominio } from '../../../shared/dominio/validaciones';
export const CERO = new Decimal(0);

export interface Tasas { ted: Decimal; tem: Decimal }

/** `valorPct` en porcentaje: 24 = 24 %. */
export function convertirTasas(tipo: TipoTasa, valorPct: Decimal.Value, cap: Capitalizacion = 'Diaria'): Tasas {
  if (!['Nominal','Efectiva'].includes(tipo) || !D(valorPct).isFinite() || D(valorPct).lt(0) || tipo==='Nominal' && !['Diaria','Mensual'].includes(cap)) throw new ErrorDeDominio('Tasa o capitalización inválida.');
  const t = D(valorPct).div(100);
  if (tipo === 'Nominal') {
    if (cap === 'Diaria') {
      const ted = t.div(360);
      return { ted, tem: ted.plus(1).pow(30).minus(1) };
    }
    const tem = t.div(12);
    return { ted: tem.plus(1).pow(D(1).div(30)).minus(1), tem };
  }
  return { ted: t.plus(1).pow(D(1).div(360)).minus(1), tem: t.plus(1).pow(D(30).div(360)).minus(1) };
}

/* ---------- Ciclo de corte ---------- */
export interface Ciclo { ciclo: 0 | 1; corte: Date; vencimiento: Date; dias: number }

/** La compra pertenece al ciclo vigente si F_compra <= F_corte de ese mes. */
export function antesDelCorte(fc: Date, diaCorte: number, hora = '00:00', horaCorte = '23:59'): boolean {
  const corte = establecerDia(fc.getUTCFullYear(), fc.getUTCMonth()+1, diaCorte);
  return fc.getTime() < corte.getTime() || fc.getTime() === corte.getTime() && hora <= horaCorte;
}

export function resolverCiclo(fc: Date, diaCorte: number, diaPago: number, hora = '00:00', horaCorte = '23:59'): Ciclo {
  const y = fc.getUTCFullYear();
  const m = fc.getUTCMonth() + 1;
  const corte = establecerDia(y, m, diaCorte);
  if (antesDelCorte(fc, diaCorte, hora, horaCorte)) {
    const v = establecerDia(y, m, diaPago);
    return { ciclo: 0, corte, vencimiento: v, dias: diasEntre(fc, v) };
  }
  const v = establecerDia(y, m + 1, diaPago);
  return { ciclo: 1, corte, vencimiento: v, dias: diasEntre(fc, v) };
}

/* ---------- Algoritmo 3: liquidación a fin de mes ---------- */
export interface Liquidacion {
  ciclo: 0 | 1; vencimiento: Date; dias: number;
  interesComp: Decimal; montoVencido: Decimal;
  diasMora: number; interesMora: Decimal; deudaTotal: Decimal;
}

export function liquidarFinDeMes(a: {
  capital: Decimal; fechaCompra: Date; diaCorte: number; diaPago: number;
  tedComp: Decimal; tedMora: Decimal; fechaRealPago: Date;
  hora?: string; horaCorte?: string;
}): Liquidacion {
  const c = resolverCiclo(a.fechaCompra, a.diaCorte, a.diaPago, a.hora, a.horaCorte);
  const diasMora = a.fechaRealPago.getTime() > c.vencimiento.getTime() ? diasEntre(c.vencimiento, a.fechaRealPago) : 0;
  // El compensatorio corre desde la compra hasta el pago real (no se congela al vencimiento).
  const interesComp = r2(a.capital.mul(a.tedComp.plus(1).pow(c.dias + diasMora).minus(1)));
  const montoVencido = r2(a.capital.plus(interesComp));
  // La mora se calcula solo sobre el capital adeudado, por los días de atraso.
  const interesMora = diasMora === 0 ? CERO : r2(a.capital.mul(a.tedMora.plus(1).pow(diasMora).minus(1)));
  return { ciclo: c.ciclo, vencimiento: c.vencimiento, dias: c.dias, interesComp, montoVencido, diasMora, interesMora, deudaTotal: r2(montoVencido.plus(interesMora)) };
}

/* ---------- Algoritmo 4: cronograma francés con gracia total capitalizable ---------- */
export interface FilaCronograma {
  k: number; fecha: Date; gracia: string; diasPeriodo: number;
  saldoInicial: Decimal; interes: Decimal; cuota: Decimal; amortizacion: Decimal; saldoFinal: Decimal;
}

export interface Cronograma {
  diasGracia: number; capitalAjustado: Decimal; interesGracia: Decimal; cuotaFija: Decimal;
  filas: FilaCronograma[]; totalIntereses: Decimal; totalCuotas: Decimal; totalAmortizado: Decimal; cierra: boolean;
}

export function generarCronogramaFrances(a: {
  capital: Decimal; fechaCompra: Date; diaCorte: number; diaPago: number; ted: Decimal; tem: Decimal; nMeses: number;
  hora?: string; horaCorte?: string;
}): Cronograma {
  const { capital, fechaCompra: fc, ted, tem, nMeses: n } = a;
  if (!capital.isFinite() || capital.lte(0) || !Number.isInteger(n) || n<1 || ted.lt(0) || tem.lt(0)) throw new ErrorDeDominio('Capital, tasa o plazo inválido.');
  // El ciclo que factura la compra (antes o después del corte) fija el fin de la gracia: su fecha de pago.
  // Compra después del corte → gracia hasta el pago del ciclo siguiente (QA-ALG-01, alternativa B).
  const base = resolverCiclo(fc, a.diaCorte, a.diaPago, a.hora, a.horaCorte).vencimiento;
  const yb = base.getUTCFullYear();
  const mb = base.getUTCMonth() + 1;

  const diasGracia = diasEntre(fc, base);
  const capitalAjustado = r2(capital.mul(ted.plus(1).pow(diasGracia)));
  const interesGracia = r2(capitalAjustado.minus(capital));

  const f = tem.plus(1).pow(n);
  const cuotaFija = tem.isZero() ? r2(capitalAjustado.div(n)) : r2(capitalAjustado.mul(tem.mul(f).div(f.minus(1))));

  const filas: FilaCronograma[] = [{
    k: 0, fecha: base, gracia: diasGracia > 0 ? `T (${diasGracia} d)` : 'S', diasPeriodo: diasGracia,
    saldoInicial: capital, interes: interesGracia, cuota: CERO, amortizacion: CERO, saldoFinal: capitalAjustado,
  }];

  let si = capitalAjustado;
  let totalIntereses = interesGracia, totalCuotas = CERO, totalAmortizado = CERO;
  for (let k = 1; k <= n; k++) {
    const interes = r2(si.mul(tem));
    let amort: Decimal, cuota: Decimal, sf: Decimal;
    if (k === n) { amort = si; cuota = r2(amort.plus(interes)); sf = CERO; }   // ajuste final: SF_n = 0.00 exacto
    else { cuota = cuotaFija; amort = r2(cuota.minus(interes)); sf = r2(si.minus(amort)); }
    if (cuota.lte(0) || amort.lt(0) || amort.gt(si) || sf.lt(0)) throw new ErrorDeDominio('El monto y plazo generan cuotas inválidas al redondear a centavos. Aumente el monto o reduzca las cuotas.');
    filas.push({ k, fecha: establecerDia(yb, mb + k, a.diaPago), gracia: 'S', diasPeriodo: 30, saldoInicial: si, interes, cuota, amortizacion: amort, saldoFinal: sf });
    totalIntereses = totalIntereses.plus(interes); totalCuotas = totalCuotas.plus(cuota); totalAmortizado = totalAmortizado.plus(amort);
    si = sf;
  }
  return { diasGracia, capitalAjustado, interesGracia, cuotaFija, filas, totalIntereses, totalCuotas, totalAmortizado, cierra: si.isZero() };
}

/* ---------- Tasa de costo efectivo anual (TCEA) ---------- */
/** TCEA como fracción (0.27 = 27 %). Tasa anual de 360 días que iguala lo que se paga con el capital financiado. */
export function tceaFinDeMes(capital: Decimal, montoVencido: Decimal, dias: number): Decimal {
  if (capital.lte(0) || dias <= 0 || montoVencido.lte(capital)) return CERO;
  return montoVencido.div(capital).pow(D(360).div(dias)).minus(1);
}

/** TCEA de un cronograma: las cuotas k se pagan a los `diasGracia + 30·k` días; se busca por bisección la tasa diaria que las trae a valor presente = capital. */
export function tceaCuotas(capital: Decimal, c: Pick<Cronograma, 'diasGracia' | 'filas'>): Decimal {
  const pagos = c.filas.filter(x => x.k > 0).map(x => ({ t: c.diasGracia + 30 * x.k, cuota: x.cuota }));
  if (capital.lte(0) || pagos.length === 0 || pagos.reduce((s, p) => s.plus(p.cuota), CERO).lte(capital)) return CERO;
  const valorPresente = (ted: Decimal) => pagos.reduce((s, p) => s.plus(p.cuota.div(ted.plus(1).pow(p.t))), CERO);
  let bajo = CERO, alto = D('0.05');
  for (let i = 0; i < 100; i++) {
    const medio = bajo.plus(alto).div(2);
    if (valorPresente(medio).gt(capital)) bajo = medio; else alto = medio;
  }
  return bajo.plus(alto).div(2).plus(1).pow(360).minus(1);
}
