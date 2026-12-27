<div align="center">

<img src="packages/openvulcan/icons/vulcan.png" alt="OpenVulcan" width="104" />

# OpenVulcan for DeepSeek Harness

**Cambia de modelo y de cuenta y elige las herramientas para cada tarea en DeepSeek Harness**

Varias cuentas · Herramientas multimodales · Compactación del contexto · Variables de entorno · Temas Vulcan

[![npm](https://img.shields.io/npm/v/%40openvulcan%2Fdsh-openvulcan)](https://www.npmjs.com/package/@openvulcan/dsh-openvulcan)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Issues](https://img.shields.io/github/issues/OpenVulcan/dsh-openvulcan)](https://github.com/OpenVulcan/dsh-openvulcan/issues)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/OpenVulcan/dsh-openvulcan/pulls)

[English](README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | **Español** | [Français](README.fr.md) | [Deutsch](README.de.md) | [Русский](README.ru.md) | [Português](README.pt-BR.md)

</div>

---

## Acerca del proyecto

OpenVulcan es un complemento de código abierto para DeepSeek Harness (DSH) en escritorio y web. Puedes escribir código con una cuenta y transcribir reuniones con otra en el mismo espacio de trabajo. Inicia sesión con tu proveedor o introduce una clave de API. No necesitas una cuenta de OpenVulcan. El proveedor determina los modelos disponibles, las cuotas y los precios.

## Instalación y actualización

Necesitas **DSH 0.4.0-rc.1 o posterior**.

En la sección de complementos de DSH, selecciona **Agregar complemento** y pega el nombre del paquete. Comprueba el autor y la versión antes de confirmar la instalación.

~~~text
@openvulcan/dsh-openvulcan
~~~

### Línea de comandos

El escritorio y la web usan perfiles independientes. Elige el comando de tu cliente y repítelo para actualizar.

#### Desktop

Cierra la aplicación, ejecuta el comando con la CLI de DSH incluida en la versión de escritorio y vuelve a abrir la aplicación.

~~~sh
dsh plugin --profile desktop add "@openvulcan/dsh-openvulcan@latest"
~~~

#### Web

Detén el servidor web de DSH, instala el complemento y vuelve a iniciar el servidor.

~~~sh
dsh plugin --profile web add "@openvulcan/dsh-openvulcan@latest"
dsh web
~~~

## Conecta tu primer modelo

1. En los ajustes, abre **Biblioteca de modelos → Añadir proveedor**. Si ya tienes el proveedor, elige **Añadir acceso** para otro servicio o **Añadir cuenta** para otra cuenta del mismo servicio.
2. Inicia sesión o introduce una clave de API. Activa un modelo y elige el modelo y la cuenta desde el menú del cuadro de chat.
3. Abre los componentes de OpenVulcan en la lista de complementos. Mantén activo el componente principal. La gestión de modelos, las variables de entorno y el tema Vulcan se pueden activar por separado.

## Funciones destacadas

### ⚙️ Proveedores y cuentas

Gestiona por separado los planes de ChatGPT, la API de OpenAI y las suscripciones a Codex. Cambia de cuenta en el chat y consulta la cuota restante si el proveedor la ofrece. Al ocultar un servicio se conserva la selección de modelos de cada cuenta.

### 🎙️ Herramientas multimodales y búsqueda

Consulta **Modelos multimodales → Compatibles**. Para transcribir audio, permite el modelo en el acceso al servicio y luego activa la transcripción en la lista de modelos configurados. Puedes elegir Tavily en los ajustes de búsqueda y extracción web de DSH.

### 🧠 Compactación del contexto

Define un umbral por modelo o pulsa el anillo de uso para ajustarlo en un chat. De los valores iniciales de 200K, 256K, 272K, 373K, 500K y 1M solo verás los que caben en la ventana del modelo. Al alcanzar el umbral, el historial se compacta en un momento seguro sin alterar el límite de contexto.

### 🔑 Ámbito de las variables de entorno

Las variables de sesión tienen prioridad sobre las del espacio de trabajo y estas sobre las globales. Introduce los secretos en el cuadro de diálogo específico. La inyección con el nombre original solo afecta a los comandos locales y a las nuevas terminales de herramientas que inicia DSH. El entorno del sistema y del usuario se mantiene intacto. Autoriza solo procesos de confianza, ya que podrán leer el valor original.

### 🎨 Espacio de trabajo Vulcan

Elige un tema en los ajustes generales y cambia el tamaño de letra, el ancho de lectura y el idioma desde la barra superior. También puedes usar los demás componentes con la interfaz original de DSH.

## Documentación y contribuciones

[Guía de uso (chino)](docs/guide.zh-CN.md) · [Compactación (chino)](docs/context-threshold.md) · [Pruebas de compatibilidad (chino)](docs/compatibility.md) · [Catálogo de modelos firmado](https://github.com/OpenVulcan/openvulcan-models)

Se agradecen las contribuciones de código y traducciones. Al informar de un problema en [GitHub Issues](https://github.com/OpenVulcan/dsh-openvulcan/issues), indica las versiones de DSH y del complemento, el cliente y los pasos para reproducirlo. Elimina antes las credenciales y los datos personales.

## Licencia

[MIT](LICENSE) · [Avisos de terceros](THIRD_PARTY_NOTICES.md)
