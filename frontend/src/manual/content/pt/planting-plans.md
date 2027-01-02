Uma série define que cultura cresce em que canteiro e quando. Planeia em três vistas em **Planeamento de culturas**: **Tabela**, **Calendário** e [Gráfico](manual:graphic). Mostram as séries da época ativa.

## Criar uma série

1. Abra **Planeamento de culturas → Tabela** e adicione uma linha com o ícone de mais.
2. Escolha a cultura e a variedade.
3. Escolha o **tipo de cultivo**: **Sementeira direta**, **Transplantação (viveiro próprio)** ou **Transplantação com plantas compradas**.
4. Introduza a data de transplantação (na sementeira direta, a data de sementeira) e escolha o canteiro.
5. Introduza a área ocupada ou o número de plantas. O outro valor é calculado a partir dos espaçamentos.

Numa cultura, **Adicionar série** abre a nova série com essa cultura. Sem época, em dispositivos táteis o botão leva primeiro à criação da primeira época.

Com o botão direito, duplica uma série, por exemplo para uma sementeira escalonada. O campo de pesquisa e **Filtrar** voltam a encontrar registos individuais. As vogais alemãs com trema também se encontram como ae, oe, ue («Moehre» encontra «Möhre»).

No telemóvel, o formulário de uma série nova pré-seleciona o **tipo de cultivo** juntamente com a cultura. Um tipo escolhido manualmente mantém-se ao mudar de cultura, se a nova cultura o oferecer. Tal como na tabela, o formulário só oferece os tipos de cultivo da cultura; o tipo guardado de uma série mantém-se, mesmo que a cultura já não o ofereça, até ser alterado.

Cada série tem o seu próprio **Tipo de planeamento**, inicialmente o da sua cultura. A coluna **Tipo de planeamento** é apresentada através de **Colunas** para o alterar ou filtrar; no telemóvel, é escolhido no formulário da série. Só pode ser alterado na época em que a série foi criada e enquanto não houver colheitas registadas. Ao escolher uma cultura, a linha mostra o respetivo tipo de planeamento; um tipo escolhido manualmente mantém-se até a cultura mudar.

Se a cultura oferecer [métodos de cultivo](manual:crops), é escolhido um em **Tipo de cultivo**, na tabela ou no formulário da série, por exemplo «Sementeira direta · Cebola de semente». A série usa então o tipo de cultivo, as durações, os espaçamentos e os períodos sazonais do método; as datas calculadas são recalculadas e as datas de colheita introduzidas mantêm-se. Uma entrada «sem método» usa os valores da cultura. Ao mudar para uma cultura que não tem o método, este é removido.

Ao mudar numa linha a cultura, o tipo de cultivo ou o método de cultivo, a data de sementeira, o início e o fim da colheita e o número de plantas ou a área são atualizados de imediato. Entre a área e o número de plantas, mantém-se o último valor introduzido e o outro é calculado; as células recalculadas ficam destacadas. O que não puder ser calculado sem espaçamento ou duração fica vazio. **Esc** repõe todos os valores. O formulário da série calcula da mesma forma.

## Mudar de canteiro

Uma série posicionada num canteiro na vista gráfica também pode ser movida para outro canteiro na tabela ou no formulário. Se o posicionamento, sem alterações, couber na mesma posição do novo canteiro e estiver livre nesse período, acompanha a série. Se o canteiro for demasiado pequeno, não tiver comprimento e largura ou a posição estiver ocupada, uma caixa de diálogo indica o motivo. **Mover sem posicionamento** muda o canteiro e remove apenas o posicionamento; a área, as linhas e o número de plantas mantêm-se, e a área do canteiro é verificada como habitualmente. Nada é deslocado, rodado ou redimensionado automaticamente. As plantas individuais e as áreas desenhadas diretamente em parcelas ou locais alteram-se na [vista gráfica](manual:graphic).

## Datas

- A data de sementeira, a data de transplantação e o início da colheita estão ligados: ao alterar um, os outros acompanham.
- No viveiro próprio, um início de viveiro planeado explicitamente tem prioridade. Caso contrário, a data de sementeira resulta da data de transplantação e da duração do viveiro.
- Uma sementeira direta tem uma única data, a de sementeira. Aparece em **Sementeira**, e **Transplantação** mostra «—». Se só uma das duas colunas estiver visível, é essa que mostra a data. O formulário tem apenas o campo da data de sementeira.
- Se a colheita deve começar num determinado dia, introduza-o em **Início da colheita**, na tabela ou no formulário da série. A data de transplantação resulta da duração da cultura e, no viveiro próprio, a data de sementeira resulta da duração do viveiro. O fim da colheita é calculado. O início da colheita está bloqueado se faltar a duração da cultura, se o início da colheita for fixo ou se o viveiro, a sementeira ou a transplantação já estiver registado. Se o início da colheita for fixo e o fim da colheita não, o fim da colheita segue o início fixo acrescido da duração da colheita. Nas culturas permanentes aplicam-se os meses anuais de colheita. As datas de colheita fixas têm um cadeado na tabela e em **Detalhes da série** e não acompanham quando muda a data de transplantação. **Voltar a calcular** na célula bloqueada (início ou fim da colheita), ou no início da colheita no formulário do telemóvel, liberta a data; na tabela, **Anular** repõe-na, no formulário a alteração só se aplica com **Guardar**. Também pode alterar ou remover as datas em **Detalhes da série**, em **Editar datas de colheita**.
- A série usa a duração da cultura do seu tipo de cultivo. As plantas compradas contam como transplantação. Se a cultura só tiver a duração para o outro tipo de cultivo, o cálculo usa essa e uma nota no início da colheita indica a que falta. Na tabela, a data aparece então com um sublinhado pontilhado. Se introduzir a duração em falta na [cultura](manual:crops), as datas das séries existentes acompanham e a nota desaparece. As datas de colheita fixas mantêm-se.
- As datas de transplantação ficam dentro da época ativa. Se a data prevista de transplantação ou sementeira de uma nova série pertencer a outra época existente, ou à seguinte que ainda não criou, é-lhe proposto guardá-la aí (criando a época). Depois a vista muda para essa época. Com **Cancelar**, os dados introduzidos continuam abertos.
- Enquanto introduz uma data planeada de sementeira ou de transplantação, o campo mostra o período recomendado, se a cultura tiver um. No viveiro próprio, a sementeira mostra o período de viveiro e a transplantação o de transplantação. O aviso verifica ambas as datas.
- Se uma data de sementeira ou de transplantação ficar fora dos períodos sazonais aplicáveis da cultura (para o ambiente de cultivo da parcela ou, na ausência deste, os gerais), surge um aviso cor de laranja com o período recomendado. Com um método de cultivo aplicam-se os seus períodos. Continua a ser possível guardar sem confirmação adicional.

## Área e número de plantas

Deixar a área em branco ou introduzir **max** usa a área restante do canteiro. Se não houver área livre, uma caixa de diálogo indica-o. Nomeia as séries que ocupam o canteiro, com as respetivas datas. Numa nova linha da tabela, a escolha de um canteiro propõe a área livre com o número de plantas. A proposta acompanha o canteiro e as datas até introduzir uma área ou um número de plantas.

Sem linhas, o número de plantas é estimado a partir da área e dos espaçamentos (≈). Se definir linhas nos detalhes, é o número de linhas × plantas por linha.

> Exemplo: 3 linhas de 5 m com 25 cm de distância entre plantas dão 3 × 20 = 60 plantas.

No editor de linhas também é possível introduzir um total fixo no campo **Plantas**, por exemplo para um lote de plantas compradas. O último valor introduzido mantém-se sempre fixo e o campo calculado apresenta a indicação **auto**. Ao introduzir um número de plantas adapta-se primeiro o comprimento da linha; ao alterar depois o comprimento adapta-se a distância entre plantas (arredondada por defeito para caberem todas). Se em seguida alterar a distância entre plantas ou o número de linhas, o comprimento volta a adaptar-se; ao limpar **Plantas**, a contagem volta a ser calculada automaticamente a partir das linhas. O comprimento das linhas e a distância entre plantas voltam então aos últimos valores que introduziu ou, caso contrário, aos que existiam ao abrir o editor. Se o número de plantas já tiver sido introduzido na tabela, **Definir linhas** mantém-no e sugere o menor número de linhas adequado. Se as linhas ultrapassarem o comprimento medido do canteiro, uma mensagem no campo indica quantas plantas cabem no máximo. Enquanto escreve, uma indicação em **Área ocupada** mostra a área livre do canteiro se as linhas precisarem de mais, e outra em **Comprimento da linha** mostra o comprimento do lado do canteiro ao longo do qual correm as linhas se forem mais compridas. Estas indicações não bloqueiam **Guardar**. Se com a sua distância não couberem tantas linhas lado a lado no canteiro, ou se uma linha for mais curta do que a distância entre plantas, o editor apresenta um aviso; mesmo assim pode guardar.

Quando altera o número de linhas, o comprimento ou a distância entre linhas nos detalhes, o campo editável **Área ocupada** segue a fórmula linhas × comprimento × distância entre linhas (arredondada, no máximo até à área medida do canteiro). Se a faixa livre junto às linhas for mais estreita do que uma distância entre linhas, esse lado do canteiro conta como cheio. A distância entre plantas não altera a área; sem uma distância entre linhas conhecida, a área mantém-se inalterada. Um valor introduzido manualmente (no editor de linhas ou na tabela) é memorizado sem mostrar aviso de discrepância até que o número de linhas, o comprimento ou a distância entre linhas voltem a mudar. No editor de linhas, uma área calculada apresenta a indicação **auto**. Ao limpar o campo volta a área calculada a partir das linhas, que as acompanha de novo; sem uma distância entre linhas conhecida, volta a área anterior da série. As linhas e a área são guardadas em conjunto e um aumento é verificado face à área livre do canteiro. As séries existentes nunca mudam sozinhas: se a área guardada de uma série com linhas anterior diferir desta regra, um aviso neutro permite ajustá-la com um clique sem alterar linhas, distâncias nem número de plantas.

A coluna **Metros de canteiro** (**Pés de canteiro** com unidades norte-americanas) é apresentada através de **Colunas**. Indica área ÷ largura do canteiro, ou seja, o comprimento de um canteiro totalmente utilizado com esta área; não é o comprimento ocupado de um canteiro parcialmente utilizado nem o comprimento total das linhas. Ao introduzir metros de canteiro, a área e o número de plantas mudam. Aplica-se a largura do canteiro na data de transplantação; sem canteiro, a largura predefinida do canteiro das definições do projeto (≈). Se o canteiro não tiver largura registada, o campo fica vazio. O mesmo acontece se a largura só estiver registada a partir de uma data posterior à de transplantação; a sugestão indica essa data.

A coluna só de leitura **Linhas** também é apresentada através de **Colunas**. Indica o número de linhas da série. Sem linhas, mostra «—» com uma explicação. As linhas são definidas nos detalhes ou, nas séries posicionadas, na vista gráfica.

A coluna só de leitura **Colheita esperada** também pode ser apresentada através de **Colunas**. Mostra a quantidade calculada na **Unidade de colheita predefinida** da cultura (peças ou molhos inteiros através do peso médio, gramas ou onças diretamente; caso contrário, kg ou lb) e ordena pela quantidade calculada. As culturas não perenes mostram toda a plantação mesmo sem datas de colheita; as perenes mostram a projeção da época ativa. As alterações a área, metros de canteiro, número de plantas, cultura ou tipo de planeamento atualizam o valor ao guardar a linha. Quando faltam dados como rendimento esperado, unidade de rendimento, área ou número de plantas, não é mostrada nenhuma quantidade e a dica (acessível por teclado) indica o motivo. O mesmo valor aparece nos **detalhes da série** no computador e no telemóvel.

## Planeado e real

A tabela tem três vistas de datas:

- **Planeadas**: ver e editar as datas planeadas. É a vista predefinida.
- **Reais**: as datas registadas; os valores em falta ficam em branco.
- **Reais ou planeadas**: a data real ou, se faltar, a data planeada; nas colheitas, a colheita estimada com base nas datas reais.

As datas reais editam-se em **Reais** e **Reais ou planeadas**. A tabela guarda a última vista neste navegador. No telemóvel, registe as datas reais na série aberta. Em **Planeadas**, as células de data das linhas de histórico importadas ficam vazias mas assinaladas: só têm datas reais, visíveis em **Reais** e **Reais ou planeadas**.

Se uma cultura já estiver no terreno, adicione uma linha em **Reais** ou **Reais ou planeadas** e introduza a data real de sementeira ou de transplantação. A linha é guardada sem data planeada; as restantes datas reais registam-se depois. Se a data estiver noutra época, escolhe-se a época. As datas reais movem o calendário, a ocupação e a previsão de produção; as datas planeadas não se alteram. Se revelarem um conflito com outras séries, a linha é guardada na mesma e surge um aviso. Um viveiro por si só ainda não ocupa área. Se introduzir em **Planeadas** uma data planeada anterior à época e que não esteja no futuro, o aviso de erro pergunta se a cultura já está no canteiro. **Registar como data efetiva** transforma a data em data efetiva e remove a data planeada; a linha continua em edição e só é guardada depois. Num plano de cultivo já guardado, é um único passo que pode anular. No telemóvel, o formulário oferece o mesmo botão.

Uma data efetiva não pode estar no futuro. Se introduzir uma, nada é guardado. Para o início do viveiro, a sementeira e a transplantação, o aviso de erro oferece **Registar como data planeada**: a data passa a ser a planeada e a tabela muda para **Planeadas**, para que as linhas seguintes também sejam planeadas; guardar continua a ser consigo. As datas de colheita não têm este botão, porque a colheita planeada acompanha a data de transplantação. Os detalhes do plano de cultivo e a importação também recusam datas efetivas no futuro.

Isto também se aplica a culturas plantadas antes da sua primeira época, por exemplo uma sebe de amoras de 2006: introduza a verdadeira data real. A série pertence à primeira época, mantém a sua data e não precisa de nenhuma época anterior; se a adicionar numa época posterior, é-lhe proposta a primeira época. O calendário e o Gráfico mostram-na a partir do início da época selecionada, e não gera tarefas nem necessidades de sementes ou plantas jovens. Nas culturas perenes, a data de fim da cultura é proposta a partir da data real de plantação mais a **Vida útil da cultura**, e a idade produtiva conta a partir da plantação. Se essa data já for anterior à época, surge um ícone de aviso junto à cultura e a série ainda não ocupa a área. Se a cultura ainda estiver no terreno, abra **Detalhes da série** e introduza a data prevista com **Editar a data de fim da cultura**. Nas épocas seguintes continua depois como as outras culturas perenes.

## Rotação de culturas e canteiros adequados

Ao atribuir um canteiro, a rotação de culturas é verificada. Se a mesma família botânica regressar demasiado cedo ao canteiro, aparece um aviso. **Mostrar canteiros adequados** lista canteiros livres no período e compatíveis com a rotação de culturas. As culturas da mesma família que crescem ao mesmo tempo no canteiro não geram avisos entre si. Se uma só suceder à outra durante a fase de colheita, continua a ser verificada. Uma cultura permanente também é verificada, uma única vez, quando é plantada. Uma cultura posterior da mesma família conta o intervalo de rotação a partir do ano da data de fim da cultura permanente.

## Calendário de cultivo

**Planeamento de culturas → Calendário** mostra as séries numa linha temporal. Ajuda a identificar a ocupação, as fases de viveiro, os períodos de colheita e as sobreposições.

- Alterne entre as vistas de ocupação e de viveiro.
- A vista de viveiro mostra as transplantações de plantas de viveiro próprias; as sementeiras diretas e as plantas compradas não têm fase de viveiro. Se a uma série faltar a data de transplantação planeada ou a duração em viveiro, uma linha acima do calendário indica o número e o motivo, por exemplo «3 séries não são apresentadas: 2 sem data de transplantação planeada, 1 sem duração em viveiro». Selecione um motivo para chegar à série ou à cultura; se forem várias, escolha primeiro numa lista. Uma data real por si só não basta.
- Passe o rato sobre um registo para ver os detalhes.
- **Mover período** arrasta uma série para a esquerda ou para a direita. Todas as fases movem-se em conjunto.
- Se a área livre do canteiro não chegar para o novo período, o calendário contorna a barra a vermelho e indica quanta área falta. Ao largá-la, **Utilizar área restante** guarda em conjunto o novo período e a área reduzida; **Cancelar** deixa a série inalterada. Se não houver área livre, se a área resultar de linhas, do Gráfico ou de plantas individuais, ou se já houver datas, colheitas ou perdas registadas, só pode cancelar.
- Se uma barra começar com uma data real, uma linha tracejada assinala um início planeado diferente. Se o início real for posterior, um contorno tracejado vai do início planeado até à barra. A informação da barra indica a diferença em dias. Essa barra não se move no calendário: altere a data real na tabela.

## Notas e fotografias

O ícone de notas de uma linha guarda observações, fotografias e anexos diretamente na série. Se eliminar uma fotografia, **Anular** na mensagem recupera-a de imediato.

## Registar colheitas e perdas diretamente

A partir do menu de ações de uma linha guardada (clique direito ou menu de três pontos) e do menu dos cartões no telemóvel, **Registar colheita** e **Registar perda** abrem diretamente a janela de registo sem passar pelos detalhes da série. A cultura, a atribuição e a data da época ficam pré-preenchidas; os registos existentes continuam editáveis nos detalhes ou em **Colheitas**.
