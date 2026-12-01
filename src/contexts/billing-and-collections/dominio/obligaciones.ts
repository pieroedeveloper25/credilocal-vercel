import type { ClienteDeCobranza, LineaDeuda, Obligacion, VentaCobrable } from './modelos';
import { D, r2 } from '../../../shared/dominio/decimal';
import { diasEntre, fechaPagoPeriodo, fechaValida, parseFecha } from '../../../shared/dominio/fechas';
import { exigir } from '../../../shared/dominio/validaciones';
type ConObligaciones = { obligaciones?: Obligacion[] };
export function corteDelPeriodo(d: ConObligaciones, c: ClienteDeCobranza, periodo: string) {
    const cortes = (d.obligaciones ?? []).filter(o => o.clienteId === c.id && o.tiendaId === c.tiendaId && o.vencimiento.slice(0, 7) === periodo).map(o => o.corteAsignado).sort();
    return cortes[cortes.length - 1] ?? `${fechaPagoPeriodo(periodo, c.diaCorte)}T${c.horaCorte ?? '23:59'}`;
}

export function deudaLinea(d: ConObligaciones & { ventas: VentaCobrable[] }, c: ClienteDeCobranza) {
    // La gracia capitalizada forma parte del cronograma, pero no consume línea adicional.
    return r2(d.ventas.filter(v => v.clienteId === c.id && v.tiendaId === c.tiendaId).reduce((total, v) => {
        const obs = (d.obligaciones ?? []).filter(o => o.ventaId === v.id);
        const pendiente = obs.filter(o => !o.pagada).reduce((a, o) => a.plus(o.capital), D(0));
        const base = obs.reduce((a, o) => a.plus(o.capital), D(0));
        return total.plus(base.gt(0) ? D(v.capital).mul(pendiente).div(base) : 0);
    }, D(0)));
}

export function liquidarObligaciones(d: ConObligaciones, c: ClienteDeCobranza, periodo: string, fechaReal: string, alCorte?: string) {
    exigir(fechaValida(fechaReal), 'Ingrese una fecha real válida.');
    const fechas = (d.obligaciones ?? []).filter(o => o.clienteId === c.id && o.tiendaId === c.tiendaId && o.vencimiento.slice(0, 7) === periodo).map(o => o.vencimiento).sort();
    const prevista = fechas[fechas.length - 1] ?? fechaPagoPeriodo(periodo, c.diaPago);
    const limite = fechaReal > prevista ? fechaReal : prevista;
    const lineas: LineaDeuda[] = (d.obligaciones ?? []).filter(o => o.clienteId === c.id && o.tiendaId === c.tiendaId && o.vencimiento <= limite &&
        (alCorte ? o.corteAsignado <= alCorte && (!o.pagada || !!o.fechaPago && `${o.fechaPago}T${o.horaPago ?? '23:59'}` > alCorte) : !o.pagada))
        .sort((a, b) => `${a.fechaCompra}T${a.hora}:${a.id}`.localeCompare(`${b.fechaCompra}T${b.hora}:${b.id}`)).map(o => {
        exigir(fechaReal >= o.fechaCompra, 'La fecha de pago no puede ser anterior a la compra.');
        const diasMora = Math.max(0, diasEntre(parseFecha(o.vencimiento), parseFecha(fechaReal)));
        const dias = diasEntre(parseFecha(o.fechaCompra), parseFecha(o.vencimiento));
        // Con atraso, el compensatorio sigue corriendo hasta el pago real: a fin de mes se recalcula desde la compra,
        // en cuotas se suma el compensatorio del capital de la cuota por los días de atraso.
        const ted = D(o.tedComp ?? 0);
        const comp = diasMora === 0 || ted.eq(0) ? D(o.comp) : o.cuota
            ? r2(D(o.comp).plus(D(o.capital).mul(ted.plus(1).pow(diasMora).minus(1))))
            : r2(D(o.capital).mul(ted.plus(1).pow(dias + diasMora).minus(1)));
        // La mora se calcula solo sobre el capital adeudado.
        const mora = r2(D(o.capital).mul(D(1).plus(o.tedMora).pow(diasMora).minus(1)));
        return { ...o, comp: comp.toFixed(2), mora: mora.toFixed(2), total: D(o.capital).plus(comp).plus(mora).toFixed(2), dias, diasMora };
    });
    const sum = (f: 'capital' | 'comp' | 'mora') => lineas.reduce((a, l) => a.plus(l[f]), D(0));
    const capital = sum('capital'), comp = sum('comp'), mora = sum('mora');
    return { lineas, capital, comp, mora, total: capital.plus(comp).plus(mora), vencimiento: parseFecha(prevista), diasMora: Math.max(0, ...lineas.map(l => l.diasMora)) };
}

export function contextoListado(o: Obligacion, concepto: string, fecha: string) {
    const esMora = concepto === 'Interés por mora', esCapital = concepto.startsWith('Capital');
    return { vencimiento: o.vencimiento, dias: esMora ? Math.max(0, diasEntre(parseFecha(o.vencimiento), parseFecha(fecha))) : o.cuota ? 30 : diasEntre(parseFecha(o.fechaCompra), parseFecha(o.vencimiento)), tasa: esCapital ? '' : esMora ? o.tedMora : o.cuota ? (o.temComp ?? '') : (o.tedComp ?? ''), baseTasa: esCapital ? '' : esMora ? 'TED mora' : o.cuota ? 'TEM' : 'TED' };
}
