A vista gráfica mostra as áreas de cultivo como planta à escala, tal como estão no terreno. Encontra-a em **Planeamento de culturas → Gráfico**.

> A vista gráfica está marcada como **Beta** e ainda em desenvolvimento. É opcional: pode planear todo o cultivo nas tabelas. Ambas usam os mesmos dados; as posições nunca são acrescentadas automaticamente.

## Escolher exploração e modo

1. Se tiver várias explorações, escolha a exploração na barra de ferramentas acima do gráfico. Uma exploração única é selecionada automaticamente.
2. Escolha o modo:
   - **Planeamento**: colocar plantas nos canteiros e posicionar séries.
   - **Editar áreas**: adicionar, mover e rodar parcelas e canteiros e alterar as suas dimensões.

O botão do calendário define a **Data de referência das culturas**. Se hoje estiver dentro da época selecionada, o gráfico abre em **Hoje**; caso contrário, em **Época completa**. A sua escolha é mantida.

## Selecionar

- Clique num canteiro, parcela ou plantação para ver os detalhes e as tarefas no painel lateral. No telemóvel, aparecem num painel na parte inferior.
- Clique ou toque no nome de uma parcela ou de um canteiro para selecionar essa área mesmo quando está totalmente coberta por canteiros ou plantações, ou quando o nome da parcela surge fora com uma linha de chamada. Além disso, uma ligação no painel lateral (ou no painel inferior ou na barra de ferramentas em ecrãs estreitos) permite selecionar diretamente a área que contém uma plantação ou um canteiro selecionado.
- Marque as tarefas diretamente no painel lateral. As tarefas concluídas passam para baixo num grupo recolhível (recolhido por predefinição numa nova seleção) e podem ser reabertas desmarcando a caixa; as tarefas concluídas também podem ser reabertas nas páginas de detalhe das áreas de cultivo.
- `Shift`, `Ctrl` ou `⌘` + clique acrescenta objetos à seleção ou retira-os.
- Trace um retângulo de seleção a partir de um espaço vazio e, em **Editar áreas**, também a partir do interior de uma parcela não selecionada; com `Shift` junta-se à seleção.
- Nos ecrãs táteis, prima um objeto sem soltar, escolha **Selecionar vários** e toque nos outros objetos. **Selecionar com uma caixa** está nas ferramentas do esquema.

## Deslocar a vista e ampliar

- **Deslocar**: arraste com o botão do meio do rato, com `Espaço` premido ou com a ferramenta mão (`H`). Também funciona sobre objetos e durante uma edição. Nos ecrãs táteis, arraste com um dedo.
- **Teclas de seta**: com o foco no gráfico, movem uma seleção deslocável; caso contrário, a vista. `Ctrl` + seta (`⌘` + seta no Mac) move sempre a vista.
- **Ampliar**: com a roda do rato, um gesto de pinça ou os botões de zoom. **Enquadrar toda a vista** mostra a exploração inteira.
- Aproxime a vista para ver as linhas e os pontos de plantação planeados.

## Adicionar plantas

**Adicionar plantas** trabalha na área selecionada:

- **Uma a uma** coloca uma planta por clique, por exemplo uma árvore de fruto. Cada planta é guardada ao colocá-la, como descrito abaixo para linhas e zonas (**Cancelar** ou **Concluído**, sem **Guardar**); todas as plantas de uma área de cultivo vão para o mesmo plano. Se vários planos existentes coincidirem com a cultura e a data, o painel lateral pergunta uma só vez, depois da primeira planta, se ela se junta a um deles ou cria um plano novo; até responder, a planta fica por guardar, e a resposta vale para esta área de cultivo durante a sessão. Se a gravação falhar, a planta continua visível como não guardada, com **Tentar novamente** e **Descartar**. **Anular** remove exatamente a última planta colocada e, na primeira de um plano novo, também o plano; **Refazer** restaura-a. As plantas individuais só podem ser guardadas se a exploração tiver comprimento e largura; sem eles, o Gráfico não coloca nenhuma planta e indica-o no painel lateral.
- **Linha** e **Zona** precisam de dois pontos: arraste, ou clique ou toque duas vezes. Sem seleção, desenham na área de cultivo onde se começa, que a vista gráfica destaca e mostra como destino. Cada linha ou zona é guardada ao soltar: a primeira cria o plano de cultivo e cada uma das seguintes na mesma área de cultivo junta-se a ele. Começar noutra área de cultivo cria um plano separado com a mesma cultura, a mesma data e as mesmas definições; ao voltar a uma área, o seu plano continua. No topo do painel lateral estão o título («Adicionar plantas» e, a partir da primeira linha, a cultura) e, no extremo oposto, o botão que termina o desenho: **Cancelar** enquanto nada tiver sido desenhado nesta sessão e **Concluído** depois; premir `Esc` duas vezes também o termina (a primeira descarta uma linha ou zona iniciada). As disposições guardadas mantêm-se em ambos os casos. Um breve **Guardado** junto ao resumo («3 linhas · 501 plantas») confirma a gravação. Se falhar, uma caixa de erro que nomeia a disposição não guardada ocupa o seu lugar, com **Tentar novamente** e **Descartar**. Sem cultura, aparece apenas a indicação «Escolha primeiro uma cultura.». **Anular** remove exatamente a última linha ou zona desenhada e, na primeira, também o plano criado; **Refazer** restaura-a.
- Para continuar mais tarde a desenhar num plano guardado, selecione a sua disposição e escolha **Desenhar outra linha** ou **Desenhar outra zona**. Se o plano não puder ser alterado (acesso só de leitura, trabalhos registados, número máximo de disposições), a ação indica o motivo.
- **Preencher toda a área** planta a área inteira.

As hortícolas desenhadas como zona num canteiro passam a ser uma disposição da plantação. Nas plantas individuais, o ponto indica a posição do caule e o círculo translúcido o diâmetro da planta.

Selecione uma disposição da plantação guardada para a alterar diretamente: arraste-a para a mover, arraste as pegas para a redimensionar ou introduza valores exatos no painel lateral. A vista gráfica guarda ao largar, ao premir `Enter` ou ao sair dos campos; `Esc` descarta os valores escritos e `Ctrl` + `Z` (`⌘` + `Z` no Mac) anula uma alteração guardada. **Valores do cultivo** mantém-se visível no topo do painel lateral e mostra como mudam a área, as linhas, o comprimento total das linhas e o número de plantas (atual → novo); a vista gráfica só pergunta antes se já houver trabalho registado. Em **Mais ações** na disposição selecionada encontra **Converter em plantas individuais** para converter uma disposição em linhas quando necessário.

Uma série que a vista gráfica dispõe automaticamente (**Disposição automática**) é selecionada e alterada da mesma forma. Selecioná-la, fazer zoom, mudar a data ou recarregar a página não guarda nada. A primeira alteração concluída (mover, redimensionar, um valor escrito, linhas ou direção) fixa a sua posição na mesma série e a indicação desaparece. `Ctrl` + `Z` (`⌘` + `Z` no Mac) repõe a disposição automática.

Numa disposição em linhas, o último valor introduzido fica fixo e o outro adapta-se. Se introduzir o **Número de linhas**, exatamente esse número de linhas é distribuído uniformemente pelo retângulo inalterado e a **Distância entre linhas** é calculada (arredondada ligeiramente por defeito; uma margem introduzida é mantida). Se introduzir a **Distância entre linhas**, ela é mantida exatamente e o número de linhas resulta do tamanho. O campo calculado leva a marca «auto». Ao redimensionar a disposição, também com o teclado ou em **Posição e dimensões**, o valor fixo é mantido: com uma distância fixa, acrescentam-se ou retiram-se linhas; com um número de linhas fixo, as linhas afastam-se ou aproximam-se. Esvazie o número de linhas para voltar ao número automático. Se a distância calculada for menor do que a recomendada, surge um aviso, mas a introdução não é bloqueada.

## Mover plantas guardadas

Arraste uma planta guardada para corrigir a sua posição; nos ecrãs táteis, toque-lhe primeiro. Se ficar noutra área de cultivo, a série é dividida ou a planta junta-se a uma série correspondente. A colheita atribuída é repartida pelo número de plantas.

## Editar áreas

No modo **Editar áreas**, adiciona parcelas e canteiros, move-os ou altera as suas dimensões. Mova uma parcela pelo rebordo, pelo seu nome ou, depois de selecionada, a partir do interior — incluindo ao arrastar a partir de um dos seus canteiros (para mover um único canteiro numa parcela selecionada, clique primeiro no canteiro e depois arraste-o). `Delete` verifica se a seleção pode ser removida.

- Ao criar uma parcela ou um canteiro, introduza o comprimento e a largura ou desenhe um retângulo diretamente no espaço livre da área superior (nos ecrãs táteis, toque em dois cantos). O rascunho mantém-se no espaço livre, atualiza as medidas em direto no mesmo formulário, pode ser movido ou redimensionado com as pegas e só é criado ao clicar em **Guardar**; `Esc` cancela.
- Se alterar o comprimento de uma parcela, os canteiros com o mesmo comprimento mudam com ela logo ao arrastar. Numa parcela mais curta, os canteiros que ficariam de fora deslocam-se para dentro e só são encurtados se já não couberem. `Esc` cancela o arrastamento e `Ctrl` + `Z` (`⌘` + `Z` no Mac) repõe em conjunto a parcela, os canteiros e as séries. Alterar a largura não muda os canteiros. Depois de escrever um comprimento ou uma largura e de o valor estar guardado, o atalho também funciona com o cursor ainda no campo; enquanto não estiver guardado, anula apenas o texto escrito.
- Se uma exploração ainda não tiver parcelas, o cartão acima do gráfico oferece **Adicionar parcela** e **Ir para as áreas de cultivo**. Também pode planear diretamente na exploração sem parcelas.
- O azul-claro indica a área livre fora das parcelas e o verde-claro a área livre dentro das parcelas, fora dos canteiros.
- As parcelas sem dimensões completas surgem como marcador provisório tracejado com contorno descontínuo e uma etiqueta junto ao nome (sem gerar erro nos avisos de disposição). Quando selecionadas, **Introduzir dimensões** no painel lateral abre diretamente o editor de dimensões.
- Um aviso de disposição assinala caminhos demasiado estreitos; um problema de disposição, sobreposições ou áreas fora do limite.
- Quando o cultivo iniciado ou tarefas concluídas bloqueiam uma alteração de dimensões na época selecionada, o diálogo indica o motivo, o passo seguinte adequado (uma época posterior válida, criar a época seguinte ou registar o fim da colheita ou a data de fim da cultura) e oferece diretamente **Corrigir as medidas** com os valores introduzidos.

## Registar uma perda na vista gráfica

Para uma planta individual ou uma disposição selecionada, **Registar perda** está disponível diretamente no painel lateral e nos menus de contexto e de três pontos. A perda é guardada na série correspondente para a época ativa sem eliminar marcadores nem reduzir quantidades planeadas; com plantas individuais selecionadas, pode confirmar explicitamente o número selecionado como quantificação.

## Quando a gravação falha

Se a gravação de uma alteração na vista gráfica falhar (desenhar, mover, redimensionar, remover, dimensões, espaçamento dos caminhos ou estado de uma tarefa), a primeira frase indica o que foi afetado e a segunda linha explica a causa e o passo seguinte: sem ligação, tempo esgotado, erro no servidor, atualização em curso, sessão expirada, falta de permissão ou um registo que já não existe. **Tentar novamente** só aparece quando uma nova tentativa pode resultar; em caso de falta de permissão ou de registo eliminado, a caixa de erro ao desenhar oferece apenas **Descartar**. Após um tempo esgotado, a mensagem não afirma que nada foi guardado e tentar novamente o primeiro traçado nunca cria uma segunda série.
