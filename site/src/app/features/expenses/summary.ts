import { Component, ElementRef, EventEmitter, inject, Output, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ACCOUNTING_APPLICATION } from '../../core/application-interface/accounting.application';
import { ExpenseReport, ExpenseLine, ExpenseTotal } from '../../core/application-interface/expenses';
import { formatMoney, money, Transaction } from '../../core/domain-model/accounting.types';
import { DocumentPanel } from '../attachments/document-panel';

@Component({standalone:true,selector:'app-expenses',imports:[FormsModule,DocumentPanel],
  templateUrl:'./summary.html',styleUrl:'./expenses.scss'})
export class ExpenseSummary {
  @ViewChild('panel') panel!: ElementRef<HTMLDialogElement>;
  @Output() closed = new EventEmitter<void>();
  @Output() review = new EventEmitter<Transaction>();
  app = inject(ACCOUNTING_APPLICATION);
  sources = this.app.listAccounts();
  year:number|null = this.app.getCompany().activeTaxYear;
  scope = {from:this.year+'-01-01',through:this.year+'-12-31',source:''};
  report?: ExpenseReport;
  totals:ExpenseTotal[]=[];
  detail?: ExpenseLine[];
  title='';
  exceptions?:Transaction[];
  receipt?:Transaction;
  error='';
  amount = (value:bigint)=>formatMoney(money(value));
  ngOnInit(){this.refresh();}
  ngAfterViewInit(){this.panel.nativeElement.showModal();}
  calendar(){
    this.scope.from=this.year+'-01-01';
    this.scope.through=this.year+'-12-31';
    this.refresh();
  }
  refresh(){
    this.error='';
    this.report=undefined;
    this.detail=this.exceptions=undefined;
    try {
      this.report=this.app.expenseSummary(this.scope);
      this.totals=[...this.report.categories,this.report.totals];
    } catch(e){this.error=(e as Error).message;}
  }
  drill(item:ExpenseTotal,kind:'all'|'payments'|'refunds'){
    this.title=item.path+' · '+kind;
    this.detail=this.report!.lines.filter(line=>(!item.id||line.ancestors.includes(item.id)) &&
      (kind==='all'||(kind==='payments'?line.amount<0n:line.amount>0n)));
  }
}
